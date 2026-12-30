# CUE Examples

These examples show how Cues and Cue Cards can be used in different domains. Each example contains a JSON Cue and the Markdown Cue Card (or Cards) it references.

The URLs in these files use reserved example domains. They illustrate where Cue Cards would be served in a real implementation; the URLs are not live endpoints. The links below map each example URL to the corresponding local file. A real CUE consumer would use HTTP GET to retrieve the cards from their providers.

## Cooking — display a recipe

A recipe app asks a kitchen display to show a recipe. Neither system needs to use AI. The Cue Card is simply a Markdown document with no front matter.

* [Cue](cooking/cue.json)
* [Cue Card: chickpea-salad.md](cooking/chickpea-salad.md) — `https://recipes.example.com/cue/chickpea-salad.md`

## Education — generate review questions

A learning management system asks a tutoring assistant to generate questions from a lesson. The grade and subject are examples of application-specific metadata, not fields defined by CUE.

* [Cue](education/cue.json)
* [Cue Card: water-cycle.md](education/water-cycle.md) — `https://classroom.example.com/lessons/water-cycle.md`

## Manufacturing — prepare an inspection checklist

A production planning system asks a quality inspection application to prepare a checklist for a work order. The work order references a packaging standard maintained by a separate quality management system.

* [Cue](manufacturing/cue.json)
* [Cue Card: work-order.md](manufacturing/work-order.md) — `https://production.example.com/work-orders/wo-1042.md`
* [Referenced Cue Card: carton-label.md](manufacturing/carton-label.md) — `https://quality.example.org/standards/carton-label.md`

## Software development — implement a feature

An issue tracker sends a feature request to a coding assistant. The issue references both engineering standards and product export guidelines, maintained in different systems. Its context list mixes a plain URL and an annotated reference.

* [Cue](software-development/cue.json)
* [Cue Card: issue-148.md](software-development/issue-148.md) — `https://issues.example.com/tickets/issue-148.md`
* [Referenced Cue Card: code-conventions.md](software-development/code-conventions.md) — `https://engineering.example.org/standards/code-conventions.md`
* [Referenced Cue Card: data-exports.md](software-development/data-exports.md) — `https://product.example.net/guidelines/data-exports.md`

## Clinic administration — draft an appointment confirmation

A booking system passes appointment details to a messaging assistant for drafting. This fictional example contains administrative information only; the receiver is asked to draft the message, not send it.

* [Cue](clinic-administration/cue.json)
* [Cue Card: appointment.md](clinic-administration/appointment.md) — `https://booking.example.com/appointments/appt-217.md`

## Professional services — draft a proposal outline

A freelancer’s new business application sends a prospective engagement to a proposal assistant. The project brief uses a single annotated reference to proposal guidelines maintained by the prospective client.

* [Cue](professional-services/cue.json)
* [Cue Card: client-brief.md](professional-services/client-brief.md) — `https://projects.example.com/briefs/website-refresh.md`
* [Referenced Cue Card: proposal-guidelines.md](professional-services/proposal-guidelines.md) — `https://clients.example.org/procurement/proposal-guidelines.md`

