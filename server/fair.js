'use strict';
/* Barajeo verificable (lado servidor). Ver la explicación en public/rules.js. */
const crypto = require('crypto');
const Rules = require('../public/rules');

const newSeed = () => crypto.randomBytes(32).toString('hex');
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const isClientSeed = s => typeof s === 'string' && /^[0-9a-f]{16,64}$/.test(s);

function words(seed, room, handNo, clientMix) {
  const out = [];
  for (let b = 0; b < Rules.FAIR_BLOCKS; b++) {
    const d = crypto.createHmac('sha256', seed).update(Rules.fairMessage(room, handNo, clientMix, b)).digest();
    for (let i = 0; i < 32; i += 4) out.push(d.readUInt32BE(i));
  }
  return out;
}

const deck = (seed, room, handNo, clientMix) => Rules.deckFromWords(words(seed, room, handNo, clientMix));

module.exports = { newSeed, sha256, isClientSeed, words, deck };
