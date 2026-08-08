#!/usr/bin/env node
/** Generate a 32-byte ENVOY_ENCRYPTION_KEY (base64). */
import crypto from 'node:crypto';
console.log(crypto.randomBytes(32).toString('base64'));
