// Basic Bloom Filter with multiple hash functions (double hashing over SHA-256).
// Used as a fast "probably seen" pre-check; MongoDB's unique index is the
// final duplicate authority.

import crypto from 'node:crypto';

export class BloomFilter {
  /**
   * @param {number} size     bit array size (recommend ~10x expected items)
   * @param {number} hashCount number of hash functions
   */
  constructor(size = 100000, hashCount = 5) {
    this.size = size;
    this.hashCount = hashCount;
    this.bitArray = new Uint8Array(Math.ceil(size / 8));
  }

  // Derive two independent hashes from SHA-256, then combine them for k hashes.
  _hashes(item) {
    const buf = crypto.createHash('sha256').update(String(item)).digest();
    const h1 = buf.readUInt32BE(0);
    const h2 = buf.readUInt32BE(4);
    const results = [];
    for (let i = 0; i < this.hashCount; i++) {
      results.push((h1 + i * h2) % this.size);
    }
    return results;
  }

  add(item) {
    for (const idx of this._hashes(item)) {
      const byte = idx >> 3; // idx / 8
      const bit = idx & 7;   // idx % 8
      this.bitArray[byte] |= 1 << bit;
    }
  }

  // Returns true if the item is PROBABLY in the set (may be a false positive).
  mightContain(item) {
    for (const idx of this._hashes(item)) {
      const byte = idx >> 3;
      const bit = idx & 7;
      if ((this.bitArray[byte] & (1 << bit)) === 0) return false;
    }
    return true;
  }

  // Serialize bits so the filter can be rehydrated across restarts (optional).
  toJSON() {
    return { size: this.size, hashCount: this.hashCount, bits: Buffer.from(this.bitArray).toString('base64') };
  }

  static fromJSON(data) {
    const filter = new BloomFilter(data.size, data.hashCount);
    filter.bitArray = new Uint8Array(Buffer.from(data.bits, 'base64'));
    return filter;
  }
}
