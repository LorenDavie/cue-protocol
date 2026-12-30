const test = require('node:test');
const assert = require('node:assert/strict');
const realHttp = require('node:http');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { spawn } = require('node:child_process');

// Use real loopback sockets wherever possible; the sandbox may deny bind.
// In that case route HTTP requests in-process through the actual handlers.
let usingMemory = false;
let nextPort = 18000;
const servers = new Map();
const memoryHttp = {
    createServer(handler) {
        const server = new EventEmitter();
        server.listen = (port, address, callback) => {
            server.port = port || nextPort++;
            server.address = () => ({ port: server.port, address });
            servers.set(server.port, handler);
            queueMicrotask(callback);
            return server;
        };
        server.close = callback => { servers.delete(server.port); if (callback) queueMicrotask(callback); };
        server.closeAllConnections = () => {};
        return server;
    },
    request(url, options, callback) {
        if (typeof options === 'function') { callback = options; options = url; }
        else options = { port: Number(url.port) || 80, path: url.pathname + url.search, ...options };
        const req = new EventEmitter();
        req.destroy = error => { if (error) req.emit('error', error); req.emit('close'); };
        req.end = body => queueMicrotask(() => {
            const handler = servers.get(Number(options.port));
            if (!handler) { req.destroy(new Error('Connection refused')); return; }
            const incoming = new EventEmitter();
            incoming.method = options.method || 'GET';
            incoming.url = options.path;
            incoming.headers = { host: `127.0.0.1:${options.port}` };
            for (const [key, value] of Object.entries(options.headers || {})) incoming.headers[key.toLowerCase()] = value;
            const response = new EventEmitter();
            response.statusCode = 200;
            response.headers = {};
            response.setEncoding = () => {};
            const outgoing = {
                headersSent: false,
                writeHead(status, headers) { response.statusCode = status; response.headers = Object.fromEntries(Object.entries(headers || {}).map(([key, value]) => [key.toLowerCase(), value])); outgoing.headersSent = true; },
                destroy() { req.emit('close'); },
                end(data) {
                    callback(response);
                    if (data) response.emit('data', Buffer.from(data));
                    response.emit('end');
                    req.emit('close');
                },
            };
            handler(incoming, outgoing);
            if (body) incoming.emit('data', Buffer.from(body));
            incoming.emit('end');
        });
        return req;
    },
};
const http = {
    createServer: (...args) => (usingMemory ? memoryHttp : realHttp).createServer(...args),
    request: (...args) => (usingMemory ? memoryHttp : realHttp).request(...args),
};
test.before(async () => {
    const probe = realHttp.createServer();
    try { await listen(probe); await close(probe); }
    catch (error) {
        if (!['EPERM', 'EACCES'].includes(error.code)) throw error;
        usingMemory = true;
        console.log('Loopback sockets unavailable; running HTTP contract tests in-process.');
    }
});

// Mock the Obsidian runtime, not the plugin's HTTP transport. Fixture front
// matter is JSON (also valid YAML); real Obsidian supplies the YAML parser.
class TFile {
    constructor(filePath, markdown) {
        this.path = filePath;
        this.name = path.basename(filePath);
        this.extension = path.extname(filePath).slice(1);
        this.markdown = markdown;
    }
}
class Plugin {
    constructor(app, data) { this.app = app; this.data = data; this.commands = []; }
    async loadData() { return this.data; }
    async saveData(data) { this.data = structuredClone(data); }
    registerEvent() {}
    addCommand(command) { this.commands.push(command); }
    addSettingTab() {}
}
class Modal {}
class PluginSettingTab {}
class Notice {}
const fakeObsidian = { Plugin, Modal, PluginSettingTab, Notice, TFile, Setting: class {}, parseYaml: JSON.parse };
const filename = path.resolve(__dirname, '../main.js');
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.require = name => name === 'obsidian' ? fakeObsidian : name === 'node:http' ? http : require(name);
loaded._compile(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.helpers = { validateCard, references, postCue };', filename);
const CuePlugin = loaded.exports;
const { validateCard, references, postCue } = CuePlugin.helpers;

function frontMatter(metadata, body = '# Note\n') {
    return `---\n${JSON.stringify(metadata)}\n---\n${body}`;
}

function listen(server) {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });
}
function close(server) {
    return new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
}
async function unusedPort() {
    const server = http.createServer();
    const port = await listen(server);
    await close(server);
    return port;
}
function request(port, requestPath, { method = 'GET', headers = {} } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({ hostname: '127.0.0.1', port, path: requestPath, method, headers }, response => {
            let body = '';
            response.setEncoding('utf8');
            response.on('data', chunk => { body += chunk; });
            response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
        });
        req.on('error', reject);
        req.end();
    });
}
async function fixture(t, data = {}, notes = [new TFile('Notes/Brief.md', '# Brief\n')]) {
    const files = new Map(notes.map(file => [file.path, file]));
    const events = {};
    const app = {
        vault: {
            getAbstractFileByPath: p => files.get(p) || null,
            read: async file => file.markdown,
            on: (event, handler) => { events[event] = handler; },
        },
        fileManager: {
            processFrontMatter: async (file, modify) => {
                const parts = file.markdown.split('\n');
                const has = parts[0] === '---';
                const end = has ? parts.indexOf('---', 1) : -1;
                const meta = has ? JSON.parse(parts.slice(1, end).join('\n')) : {};
                modify(meta);
                file.markdown = frontMatter(meta, has ? parts.slice(end + 1).join('\n') : file.markdown);
            },
        },
        workspace: { on: (event, handler) => { events[event] = handler; }, getActiveFile: () => notes[0] },
    };
    const plugin = new CuePlugin(app, { port: await unusedPort(), ...data });
    await plugin.onload();
    t.after(() => plugin.onunload());
    assert.equal(plugin.listening, true);
    assert.equal(plugin.server.address().address, '127.0.0.1');
    return { plugin, files, events, file: notes[0] };
}

const pathname = url => new URL(url).pathname;

test('serves only opted-in notes, returns current Markdown, and revokes immediately', async t => {
    const { plugin, file } = await fixture(t);
    assert.equal(plugin.cards.size, 0);
    assert.equal((await request(plugin.port, '/Notes/Brief.md')).status, 404);
    const url = await plugin.expose(file);
    assert.match(url, /^http:\/\/localhost:\d+\/context\/[a-f0-9]{32}$/);
    assert.equal(await plugin.expose(file), url);
    const res = await request(plugin.port, pathname(url));
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'text/markdown; charset=utf-8');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.body, file.markdown);
    file.markdown = frontMatter({ priority: 'high' }, '# Edited\n');
    assert.equal((await request(plugin.port, pathname(url))).body, file.markdown);
    await plugin.revoke(plugin.cardId(file));
    assert.equal((await request(plugin.port, pathname(url))).status, 404);
    assert.notEqual(await plugin.expose(file), url);
});

test('blocks arbitrary paths, foreign hosts, browser origins, writes, invalid and oversized cards', async t => {
    const { plugin, file } = await fixture(t);
    const url = await plugin.expose(file);
    const p = pathname(url);
    assert.equal((await request(plugin.port, p, { headers: { Host: 'evil.example' } })).status, 403);
    assert.equal((await request(plugin.port, p, { headers: { Origin: 'https://evil.example' } })).status, 403);
    assert.equal((await request(plugin.port, p, { method: 'POST' })).status, 405);
    assert.equal((await request(plugin.port, '/context/../../Notes/Brief.md')).status, 404);
    file.markdown = frontMatter({ context: 'not a URL' });
    assert.equal((await request(plugin.port, p)).status, 422);
    const other = new TFile('bad.md', file.markdown);
    await assert.rejects(plugin.expose(other), /HTTP\(S\)/);
    file.markdown = 'a'.repeat(1024 * 1024 + 1);
    assert.equal((await request(plugin.port, p)).status, 413);
});

test('preserves URLs through rename and removes access on deletion', async t => {
    const { plugin, file, files, events } = await fixture(t);
    const url = await plugin.expose(file);
    const old = file.path;
    files.delete(old);
    file.path = 'Renamed/Brief.md';
    files.set(file.path, file);
    events.rename({ path: 'Renamed' }, 'Notes');
    assert.equal(plugin.requireUrl(file), url);
    assert.equal((await request(plugin.port, pathname(url))).status, 200);
    files.delete(file.path);
    events.delete(file);
    const replacement = new TFile(file.path, '# Private replacement');
    files.set(replacement.path, replacement);
    assert.equal((await request(plugin.port, pathname(url))).status, 404);
    assert.equal(plugin.cardId(replacement), undefined);
    await plugin.persist();
    assert.deepEqual(plugin.data.cards, {});
});

test('persistent grants survive reload; stale paths are removed', async t => {
    const id = 'a'.repeat(32);
    const stale = 'b'.repeat(32);
    const { plugin, file } = await fixture(t, { cards: { [id]: 'Notes/Brief.md', [stale]: 'missing.md' } });
    assert.equal(plugin.cardId(file), id);
    assert.equal(plugin.cards.has(stale), false);
    assert.equal((await request(plugin.port, pathname(plugin.requireUrl(file)))).status, 200);
    assert.deepEqual(plugin.data.cards, { [id]: file.path });
    await close(plugin.server);
    plugin.server = null;
    plugin.onunload();
    const reloaded = new CuePlugin(plugin.app, plugin.data);
    await reloaded.onload();
    t.after(() => reloaded.onunload());
    assert.equal(reloaded.requireUrl(file), plugin.requireUrl(file));
});

test('adds context links without destroying other properties or duplicating URLs', async t => {
    const first = new TFile('Brief.md', frontMatter({ context: 'https://example.org/one', label: 'brief' }));
    const second = new TFile('Other.md', '# Other\n');
    const { plugin } = await fixture(t, {}, [first, second]);
    const url = await plugin.expose(second);
    await plugin.addReference(first, url);
    await plugin.addReference(first, url);
    assert.deepEqual(validateCard(first.markdown), ['https://example.org/one', url]);
    assert.match(first.markdown, /"label":"brief"/);
    assert.match(first.markdown, /# Note/);
    first.markdown = frontMatter({ context: 7 });
    await assert.rejects(plugin.addReference(first, url), /reserved context/);
    assert.equal(first.markdown, frontMatter({ context: 7 }));
    assert.deepEqual(references({ context: [] }), []);
    assert.deepEqual(validateCard('# Plain Markdown'), []);
    assert.throws(() => validateCard('---\n{}'), /not closed/);
    assert.throws(() => references({ context: null }), /reserved context/);
});

test('accepts annotated references and mixed lists, preserving labels and deduplicating by URL', async t => {
    const annotated = { url: 'https://example.org/one', label: 'Original description' };
    const plain = 'https://example.org/two';
    const unlabeled = { url: 'https://example.org/three' };
    const first = new TFile('Brief.md', frontMatter({ context: annotated, priority: 'high' }));
    const { plugin } = await fixture(t, {}, [first]);
    const cardUrl = await plugin.expose(first);
    assert.deepEqual(validateCard(first.markdown), [annotated]);
    await plugin.addReference(first, plain);
    await plugin.addReference(first, annotated.url, 'Do not replace this label');
    await plugin.addReference(first, plain, 'Do not duplicate plain URL');
    const fourth = { url: 'https://example.org/four', label: 'Client guidelines' };
    await plugin.addReference(first, fourth.url, ' Client guidelines ');
    assert.deepEqual(validateCard(first.markdown), [annotated, plain, fourth]);
    assert.match(first.markdown, /"priority":"high"/);
    const res = await request(plugin.port, pathname(cardUrl));
    assert.equal(res.status, 200);
    assert.equal(res.body, first.markdown);
    assert.deepEqual(references({ context: unlabeled }), [unlabeled]);
    assert.deepEqual(references({ context: [plain, unlabeled, annotated] }), [plain, unlabeled, annotated]);
    for (const invalid of [
        { label: 'Missing URL' },
        { url: 123 },
        { url: 'ftp://example.org/card' },
        { url: plain, label: null },
        { url: plain, label: 123 },
        [plain, null],
    ]) {
        assert.throws(() => references({ context: invalid }));
        first.markdown = frontMatter({ context: invalid });
        assert.equal((await request(plugin.port, pathname(cardUrl))).status, 422);
    }
});

test('five note operations are registered and Cue construction is valid', async t => {
    const { plugin, file } = await fixture(t);
    const labels = [];
    const menu = { addSeparator() {}, addItem(init) { init({ setTitle(title) { labels.push(title); return this; }, setIcon() { return this; }, onClick() {} }); } };
    plugin.addMenu(menu, file);
    assert.deepEqual(labels, ['Expose as Cue Card', 'Add context reference…']);
    assert.throws(() => plugin.buildCue(file, 'Show.'), /Expose/);
    const url = await plugin.expose(file);
    labels.length = 0;
    plugin.addMenu(menu, file);
    assert.deepEqual(labels, ['Copy Cue Card URL', 'Send Cue…', 'Revoke Cue Card access', 'Add context reference…']);
    assert.equal(plugin.commands.length, 5);
    assert.deepEqual(plugin.buildCue(file, ' Show. '), { intent: 'Show.', context: url });
    assert.throws(() => plugin.buildCue(file, ' '), /intent/);
    const clipboard = [];
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async text => clipboard.push(text) } } });
    await plugin.copy(file);
    assert.deepEqual(clipboard, [url]);
});

test('sends JSON to a local receiver without following redirects or external URLs', async t => {
    const { plugin, file } = await fixture(t);
    await plugin.expose(file);
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', async () => {
            if (req.url === '/redirect') { res.writeHead(302, { Location: '/cue' }); res.end(); return; }
            assert.equal(req.headers['content-type'], 'application/json');
            const cue = JSON.parse(body);
            const card = await request(plugin.port, pathname(cue.context));
            res.end(JSON.stringify({ intent: cue.intent, markdown: card.body }));
        });
    });
    const port = await listen(server);
    t.after(() => close(server));
    const cue = plugin.buildCue(file, 'Show.');
    const response = JSON.parse(await postCue(`http://localhost:${port}/cue`, cue));
    assert.deepEqual(response, { intent: 'Show.', markdown: file.markdown });
    await assert.rejects(postCue(`http://localhost:${port}/redirect`, cue), /302/);
    assert.throws(() => postCue('https://example.org/cue', cue), /local HTTP/);
});

test('Python Bob resolves a real plugin context graph', async t => {
    if (usingMemory) { t.skip('Loopback socket binding unavailable'); return; }
    const referenceDir = path.resolve(__dirname, '../../../reference');
    const python = process.env.PYTHON || path.join(referenceDir, '.venv/bin/python');
    if (!fs.existsSync(python)) { t.skip('Reference Python environment not installed'); return; }
    const first = new TFile('Brief.md', '# Brief\n');
    const second = new TFile('Standards.md', '# Standards\n');
    const { plugin } = await fixture(t, {}, [first, second]);
    const secondUrl = await plugin.expose(second);
    await plugin.addReference(first, secondUrl, 'Project standards');
    const firstUrl = await plugin.expose(first);
    // Bob's real HTTP handler needs no database for POST /cue.
    const script = 'from http.server import ThreadingHTTPServer\nfrom server import Handler\ns = ThreadingHTTPServer(("127.0.0.1", 0), Handler)\ns.peer = "Bob"\nprint(s.server_port, flush=True)\ns.serve_forever()';
    const child = spawn(python, ['-u', '-c', script], { cwd: referenceDir, env: { ...process.env, CUE_OBSIDIAN_PORT: String(plugin.port) } });
    t.after(() => child.kill());
    const port = await new Promise((resolve, reject) => {
        let error = '';
        child.stderr.on('data', chunk => { error += chunk; });
        child.once('error', reject);
        child.once('exit', code => reject(new Error(`Bob stopped (${code}): ${error}`)));
        child.stdout.once('data', chunk => resolve(Number(chunk.toString().trim())));
    });
    const result = JSON.parse(await postCue(`http://localhost:${port}/cue`, plugin.buildCue(first, 'Show the brief.')));
    assert.equal(result.receiver, 'Bob');
    assert.deepEqual(result.cards, [{ url: firstUrl, markdown: first.markdown }, { url: secondUrl, markdown: second.markdown }]);
});
