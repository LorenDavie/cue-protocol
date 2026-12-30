const { Plugin, PluginSettingTab, Modal, Notice, Setting, TFile, parseYaml } = require('obsidian');
const http = require('node:http');
const { randomBytes } = require('node:crypto');

const DEFAULT_PORT = 8765;
const DEFAULT_DESTINATION = 'http://localhost:8002/cue';
const MAX_BYTES = 1024 * 1024;
const ID_PATTERN = /^[a-f0-9]{32}$/;

function message(error) {
    return error instanceof Error ? error.message : String(error);
}

function contextUrl(value) {
    if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || /\s/.test(value)) {
        throw new Error('Context must be an HTTP(S) URL.');
    }
    const url = new URL(value);
    if (!url.hostname || url.username || url.password) {
        throw new Error('Use an HTTP(S) URL without embedded credentials.');
    }
    return value;
}

function isMapping(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

function referenceUrl(reference) {
    if (isMapping(reference)) {
        if (Object.prototype.hasOwnProperty.call(reference, 'label') && typeof reference.label !== 'string') {
            throw new Error('A context reference label must be a string.');
        }
        return contextUrl(reference.url);
    }
    return contextUrl(reference);
}

function references(metadata) {
    if (metadata == null) return [];
    if (!isMapping(metadata)) {
        throw new Error('Cue Card front matter must be a YAML mapping.');
    }
    if (!Object.prototype.hasOwnProperty.call(metadata, 'context')) return [];
    const value = metadata.context;
    if (!Array.isArray(value) && typeof value !== 'string' && !isMapping(value)) {
        throw new Error('The reserved context property must be a reference or a list of references.');
    }
    const entries = Array.isArray(value) ? value : [value];
    for (const entry of entries) referenceUrl(entry);
    return entries;
}

function validateCard(markdown) {
    const lines = markdown.split(/\r?\n/);
    if (lines[0] !== '---') return [];
    const end = lines.indexOf('---', 1);
    if (end < 0) throw new Error('Cue Card front matter is not closed.');
    return references(parseYaml(lines.slice(1, end).join('\n')));
}

function destinationUrl(value) {
    const url = new URL(contextUrl(value));
    if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname) || url.hash) {
        throw new Error('This version sends Cues only to local HTTP endpoints.');
    }
    return url;
}

// POST a Cue and return the receiver's response. No redirects, proxies or retries.
function postCue(destination, cue) {
    const url = destinationUrl(destination);
    const body = JSON.stringify(cue);
    if (Buffer.byteLength(body) > MAX_BYTES) throw new Error('Cue is too large.');
    return new Promise((resolve, reject) => {
        const request = http.request(url, {
            hostname: '127.0.0.1',
            method: 'POST',
            headers: {
                Host: url.host,
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body),
            },
        }, response => {
            const chunks = [];
            let size = 0;
            response.on('data', chunk => {
                size += chunk.length;
                if (size > MAX_BYTES) {
                    request.destroy(new Error('Receiver response is too large.'));
                    return;
                }
                chunks.push(chunk);
            });
            response.on('error', reject);
            response.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                if (response.statusCode >= 200 && response.statusCode < 300) {
                    resolve(text);
                } else {
                    reject(new Error(`Receiver returned HTTP ${response.statusCode}${text ? `: ${text.slice(0, 500)}` : ''}`));
                }
            });
        });
        // A total deadline, rather than an inactivity timeout.
        const timer = setTimeout(() => request.destroy(new Error('Receiver timed out.')), 15000);
        request.on('close', () => clearTimeout(timer));
        request.on('error', reject);
        request.end(body);
    });
}

class CuePlugin extends Plugin {
    async onload() {
        const saved = await this.loadData() || {};
        this.port = Number.isInteger(saved.port) && saved.port >= 1024 && saved.port <= 65535
            ? saved.port : DEFAULT_PORT;
        this.nextPort = this.port;
        this.destination = typeof saved.destination === 'string' ? saved.destination : DEFAULT_DESTINATION;
        this.cards = new Map(Object.entries(saved.cards || {}).filter(([id, path]) =>
            ID_PATTERN.test(id) && typeof path === 'string' && path.toLowerCase().endsWith('.md')));
        this.saveQueue = Promise.resolve();
        this.active = true;
        this.server = null;
        this.listening = false;
        // Drop stale grants before serving anything. Deleted/renamed notes are
        // also handled while the plugin is enabled.
        for (const [id, path] of this.cards) {
            if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFile)) this.cards.delete(id);
        }
        await this.persist();
        this.registerEvent(this.app.vault.on('rename', (file, oldPath) => this.renamed(file, oldPath)));
        this.registerEvent(this.app.vault.on('delete', file => this.deleted(file.path)));
        this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => this.addMenu(menu, file)));
        this.registerEvent(this.app.workspace.on('editor-menu', (menu, editor, view) => this.addMenu(menu, view.file)));
        this.registerCommands();
        this.addSettingTab(new CueSettings(this.app, this));
        try {
            await this.startServer();
        } catch (error) {
            this.report(error);
        }
    }

    onunload() {
        this.active = false;
        this.listening = false;
        if (this.server) {
            this.server.close();
            this.server.closeAllConnections?.();
            this.server = null;
        }
    }

    persist() {
        // Serialize writes, preserving the latest state even if an earlier write fails.
        const data = { port: this.nextPort, destination: this.destination, cards: Object.fromEntries(this.cards) };
        this.saveQueue = this.saveQueue.catch(() => {}).then(() => this.saveData(data));
        return this.saveQueue;
    }

    report(error) {
        new Notice(`CUE: ${message(error)}`, 8000);
    }

    run(action) {
        Promise.resolve().then(action).catch(error => this.report(error));
    }

    isNote(file) {
        return file instanceof TFile && file.extension.toLowerCase() === 'md';
    }

    cardId(file) {
        if (!this.isNote(file) || this.app.vault.getAbstractFileByPath(file.path) !== file) return undefined;
        for (const [id, path] of this.cards) if (path === file.path) return id;
        return undefined;
    }

    cardUrl(id) {
        return `http://localhost:${this.port}/context/${id}`;
    }

    requireUrl(file) {
        const id = this.cardId(file);
        if (!id) throw new Error('Expose this note as a Cue Card first.');
        return this.cardUrl(id);
    }

    async expose(file) {
        if (!this.isNote(file)) throw new Error('Only Markdown notes can be exposed.');
        if (!this.listening) throw new Error('The local CUE server is not running. Check the plugin settings.');
        const path = file.path;
        const markdown = await this.app.vault.read(file);
        validateCard(markdown);
        if (Buffer.byteLength(markdown) > MAX_BYTES) throw new Error('Cue Card exceeds the 1 MiB size limit.');
        if (!this.active || file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file) {
            throw new Error('The note is no longer available at that path.');
        }
        const existing = this.cardId(file);
        if (existing) return this.cardUrl(existing);
        const id = randomBytes(16).toString('hex');
        this.cards.set(id, path);
        try {
            await this.persist();
        } catch (error) {
            this.cards.delete(id);
            throw error;
        }
        new Notice(`Cue Card exposed locally: ${file.name}`);
        return this.cardUrl(id);
    }

    async revoke(id) {
        if (!this.cards.delete(id)) return;
        await this.persist();
        new Notice('Cue Card access revoked.');
    }

    async copy(file) {
        await navigator.clipboard.writeText(this.requireUrl(file));
        new Notice('Cue Card URL copied.');
    }

    renamed(file, oldPath) {
        let changed = false;
        for (const [id, path] of this.cards) {
            if (path !== oldPath && !path.startsWith(`${oldPath}/`)) continue;
            const newPath = file.path + path.slice(oldPath.length);
            if (newPath.toLowerCase().endsWith('.md')) this.cards.set(id, newPath);
            else this.cards.delete(id);
            changed = true;
        }
        if (changed) this.run(() => this.persist());
    }

    deleted(oldPath) {
        let changed = false;
        for (const [id, path] of this.cards) {
            if (path === oldPath || path.startsWith(`${oldPath}/`)) {
                this.cards.delete(id);
                changed = true;
            }
        }
        if (changed) this.run(() => this.persist());
    }

    async addReference(file, value, label = '') {
        const url = contextUrl(value.trim());
        const annotation = label.trim();
        validateCard(await this.app.vault.read(file));
        await this.app.fileManager.processFrontMatter(file, metadata => {
            const existing = references(metadata);
            if (!existing.some(reference => referenceUrl(reference) === url)) {
                metadata.context = [...existing, annotation ? { url, label: annotation } : url];
            }
        });
        new Notice('Context reference added.');
    }

    buildCue(file, intent) {
        if (!intent.trim()) throw new Error('Enter an intent.');
        return { intent: intent.trim(), context: this.requireUrl(file) };
    }

    operations() {
        return [
            ['expose', 'Expose as Cue Card', 'globe', false, file => new ExposeModal(this, file).open()],
            ['copy-url', 'Copy Cue Card URL', 'copy', true, file => this.copy(file)],
            ['send', 'Send Cue…', 'send', true, file => new SendModal(this, file).open()],
            ['revoke', 'Revoke Cue Card access', 'shield-off', true, file => this.revoke(this.cardId(file))],
            ['add-reference', 'Add context reference…', 'link', null, file => new ReferenceModal(this, file).open()],
        ];
    }

    available(file, exposed) {
        return this.isNote(file) && (exposed === null || Boolean(this.cardId(file)) === exposed);
    }

    addMenu(menu, file) {
        if (!this.isNote(file)) return;
        menu.addSeparator();
        for (const [, label, icon, exposed, action] of this.operations()) {
            if (!this.available(file, exposed)) continue;
            menu.addItem(item => item.setTitle(label).setIcon(icon).onClick(() => this.run(() => action(file))));
        }
    }

    registerCommands() {
        for (const [id, label, , exposed, action] of this.operations()) {
            this.addCommand({ id, name: label, checkCallback: checking => {
                const file = this.app.workspace.getActiveFile();
                if (!this.available(file, exposed)) return false;
                if (!checking) this.run(() => action(file));
                return true;
            }});
        }
    }

    async startServer() {
        const server = http.createServer((request, response) => {
            this.handleRequest(request, response).catch(() => {
                if (!response.headersSent) this.respond(response, 500, 'Unable to read Cue Card.');
                else response.destroy();
            });
        });
        this.server = server;
        server.requestTimeout = 10000;
        server.headersTimeout = 5000;
        server.keepAliveTimeout = 1000;
        await new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(this.port, '127.0.0.1', () => {
                server.removeListener('error', reject);
                resolve();
            });
        }).catch(error => {
            if (this.server === server) this.server = null;
            throw new Error(`Could not start local server on port ${this.port}: ${message(error)}`);
        });
        if (!this.active) {
            server.close();
            return;
        }
        this.listening = true;
        server.on('error', error => this.report(error));
    }

    respond(response, status, body, type = 'text/plain') {
        response.writeHead(status, {
            'Content-Type': `${type}; charset=utf-8`,
            'Content-Length': Buffer.byteLength(body),
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Cross-Origin-Resource-Policy': 'same-origin',
        });
        response.end(body);
    }

    async handleRequest(request, response) {
        // Loopback binding + exact Host checks protect against DNS rebinding.
        const host = request.headers.host;
        if (![ `localhost:${this.port}`, `127.0.0.1:${this.port}` ].includes(host)) {
            return this.respond(response, 403, 'Forbidden host.');
        }
        if (!this.active || request.headers.origin) return this.respond(response, 403, 'Access denied.');
        if (request.method !== 'GET') return this.respond(response, 405, 'Method not allowed.');
        const match = /^\/context\/([a-f0-9]{32})$/.exec(request.url);
        const id = match?.[1];
        const path = id && this.cards.get(id);
        const file = path && this.app.vault.getAbstractFileByPath(path);
        if (!this.isNote(file)) return this.respond(response, 404, 'Cue Card not found.');
        const markdown = await this.app.vault.read(file);
        if (!this.active || this.cards.get(id) !== path || this.app.vault.getAbstractFileByPath(path) !== file) {
            return this.respond(response, 404, 'Cue Card not found.');
        }
        if (Buffer.byteLength(markdown) > MAX_BYTES) return this.respond(response, 413, 'Cue Card is too large.');
        try { validateCard(markdown); }
        catch (error) { return this.respond(response, 422, `Invalid Cue Card: ${message(error)}`); }
        return this.respond(response, 200, markdown, 'text/markdown');
    }
}

class CueModal extends Modal {
    constructor(plugin, file) {
        super(plugin.app);
        this.plugin = plugin;
        this.file = file;
    }

    onClose() { this.contentEl.empty(); }

    async perform(button, task) {
        button.setDisabled(true);
        try { await task(); }
        catch (error) { this.plugin.report(error); }
        finally { button.setDisabled(false); }
    }
}

class ExposeModal extends CueModal {
    onOpen() {
        this.setTitle('Expose as Cue Card');
        this.contentEl.createEl('p', { text: this.file.path });
        this.contentEl.createEl('p', { text: 'Any local process with the private Cue Card URL can read the entire current note, including its front matter. You can revoke access at any time.' });
        new Setting(this.contentEl).addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
            .addButton(button => button.setButtonText('Expose locally').setCta().onClick(() => this.perform(button, async () => {
                await this.plugin.expose(this.file);
                this.close();
            })));
    }
}

class SendModal extends CueModal {
    onOpen() {
        this.setTitle('Send Cue');
        this.contentEl.createEl('p', { text: this.file.path });
        this.contentEl.createEl('p', { text: this.plugin.requireUrl(this.file) });
        let intent = '';
        let destination = this.plugin.destination;
        new Setting(this.contentEl).setName('Intent').setDesc('What should the receiving application do?')
            .addTextArea(input => input.setPlaceholder('Show this note.').onChange(value => { intent = value; }));
        new Setting(this.contentEl).setName('Destination').setDesc('A local HTTP endpoint that accepts Cues as JSON.')
            .addText(input => input.setValue(destination).onChange(value => { destination = value; }));
        const result = this.contentEl.createEl('pre');
        result.style.whiteSpace = 'pre-wrap';
        result.style.overflowWrap = 'anywhere';
        result.style.maxHeight = '40vh';
        result.style.overflow = 'auto';
        new Setting(this.contentEl)
            .addButton(button => button.setButtonText('Copy Cue').onClick(() => this.perform(button, async () => {
                await navigator.clipboard.writeText(JSON.stringify(this.plugin.buildCue(this.file, intent), null, 2));
                new Notice('Cue JSON copied.');
            })))
            .addButton(button => button.setButtonText('Send Cue').setCta().onClick(() => this.perform(button, async () => {
                if (!this.plugin.listening) throw new Error('The local CUE server is not running.');
                const cue = this.plugin.buildCue(this.file, intent);
                result.textContent = 'Sending…';
                try {
                    const response = await postCue(destination.trim(), cue);
                    let formatted = response;
                    try { formatted = JSON.stringify(JSON.parse(response), null, 2); } catch (_) { /* plain text */ }
                    result.textContent = formatted || 'Cue accepted.';
                    this.plugin.destination = destination.trim();
                    await this.plugin.persist();
                    new Notice('Cue sent.');
                } catch (error) {
                    result.textContent = message(error);
                    throw error;
                }
            })));
    }
}

class ReferenceModal extends CueModal {
    onOpen() {
        this.setTitle('Add context reference');
        this.contentEl.createEl('p', { text: this.file.path });
        let value = '';
        let label = '';
        let urlInput;
        new Setting(this.contentEl).setName('Exposed local note').addDropdown(dropdown => {
            dropdown.addOption('', 'Select a note…');
            for (const [id, path] of this.plugin.cards) {
                if (path !== this.file.path) dropdown.addOption(id, path);
            }
            dropdown.onChange(id => {
                value = id ? this.plugin.cardUrl(id) : '';
                urlInput.setValue(value);
            });
        });
        new Setting(this.contentEl).setName('Context URL').setDesc('Select a local note above, or enter a URL from another system.')
            .addText(input => {
                urlInput = input;
                input.setPlaceholder('https://example.com/context/…').onChange(text => { value = text; });
            });
        new Setting(this.contentEl).setName('Label (optional)').setDesc('Describe the contents of the referenced Cue Card.')
            .addText(input => input.setPlaceholder('Client proposal guidelines').onChange(text => { label = text; }));
        new Setting(this.contentEl).addButton(button => button.setButtonText('Add reference').setCta().onClick(() => this.perform(button, async () => {
            await this.plugin.addReference(this.file, value, label);
            this.close();
        })));
    }
}

class CueSettings extends PluginSettingTab {
    constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
    display() {
        const { containerEl, plugin } = this;
        containerEl.empty();
        new Setting(containerEl).setName('Local server').setHeading();
        containerEl.createEl('p', { text: plugin.listening
            ? `Listening on http://localhost:${plugin.port} (this computer only).`
            : 'Server is not running. Check the port and re-enable the plugin.' });
        let port = String(plugin.nextPort);
        new Setting(containerEl).setName('Port').setDesc('Changes take effect when the plugin is disabled and re-enabled. Changing the port invalidates previously shared URLs.')
            .addText(input => input.setValue(port).onChange(value => { port = value; }))
            .addButton(button => button.setButtonText('Save port').onClick(() => plugin.run(async () => {
                const number = Number(port);
                if (!Number.isInteger(number) || number < 1024 || number > 65535) throw new Error('Enter a port between 1024 and 65535.');
                plugin.nextPort = number;
                await plugin.persist();
                new Notice('Port saved. Re-enable the plugin to apply it.');
            })));
        new Setting(containerEl).setName('Exposed Cue Cards').setHeading();
        containerEl.createEl('p', { text: 'Only these notes are shared. Keep Cue Card URLs private; they grant read access to local processes.' });
        if (!plugin.cards.size) containerEl.createEl('p', { text: 'No notes exposed.' });
        for (const [id, path] of plugin.cards) {
            new Setting(containerEl).setName(path)
                .addButton(button => button.setButtonText('Copy URL').onClick(() => plugin.run(async () => {
                    await navigator.clipboard.writeText(plugin.cardUrl(id));
                    new Notice('Cue Card URL copied.');
                })))
                .addButton(button => button.setButtonText('Revoke').onClick(() => plugin.run(async () => {
                    await plugin.revoke(id);
                    this.display();
                })));
        }
    }
}

module.exports = CuePlugin;
