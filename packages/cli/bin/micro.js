#!/usr/bin/env node
const Command = require('../scripts/command');
const create = require('../scripts/create');

Command.create()
  .then((opts) => (opts ? create(opts) : undefined))
  .catch((err) => {
    if (err && err.message) console.error(err.message);
    process.exit(1);
  });
