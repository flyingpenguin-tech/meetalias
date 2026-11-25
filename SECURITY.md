# Security policy

MeetAlias holds sign-in tokens for your team's Google or Microsoft accounts, so we take security reports seriously.

## Reporting a vulnerability

Please **don't open a public issue**. Instead, either:

- use GitHub's [private vulnerability reporting](https://github.com/flyingpenguin-tech/meetalias/security/advisories/new), or
- email **info@meetalias.com** with "Security" in the subject.

Include what you found, how to reproduce it, and what an attacker could do with it. We'll reply within 3 working days, keep you updated, and credit you in the release notes if you'd like.

## Supported versions

Fixes go into the latest release. If you self-host, keep up to date: see [operations](docs/self-hosting/operations.md).

## Scope

In scope: this repository (the app, its Docker setup and the docs). The hosted service at meetalias.com is run by Flying Penguin; report problems with it the same way.

Out of scope: problems that need an already compromised server or admin account, missing best-practice headers without a concrete attack, and denial of service by sheer volume.
