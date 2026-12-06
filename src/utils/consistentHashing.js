// Consistent hashing ring using SHA-256 + virtual nodes.
// Maps a domain -> worker queue name. Adding/removing workers only remaps
// a small fraction of domains.

import crypto from 'node:crypto';

export class ConsistentHashRing {
  /**
   * @param {string[]} nodes     physical node names (queue names)
   * @param {number} virtualNodes virtual nodes per physical node
   */
  constructor(nodes = [], virtualNodes = Number(process.env.VIRTUAL_NODES || 10)) {
    this.virtualNodes = virtualNodes;
    this.ring = new Map(); // hash(hex) -> node
    this.sortedHashes = []; // sorted hash keys
    for (const node of nodes) this.addNode(node);
  }

  _hash(value) {
    return crypto.createHash('sha256').update(value).digest('hex');
  }

  addNode(node) {
    for (let i = 0; i < this.virtualNodes; i++) {
      const key = this._hash(`${node}#${i}`);
      if (!this.ring.has(key)) {
        this.ring.set(key, node);
        this.sortedHashes.push(key);
      }
    }
    this.sortedHashes.sort();
  }

  removeNode(node) {
    for (let i = 0; i < this.virtualNodes; i++) {
      const key = this._hash(`${node}#${i}`);
      this.ring.delete(key);
      this.sortedHashes = this.sortedHashes.filter((h) => h !== key);
    }
  }

  // Get the node responsible for a key (e.g. a domain).
  getNode(key) {
    if (this.ring.size === 0) return null;
    const hash = this._hash(String(key));
    // Binary search for the first virtual node hash >= key hash (wrap around).
    let lo = 0;
    let hi = this.sortedHashes.length - 1;
    let candidate = this.sortedHashes[0];
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.sortedHashes[mid] >= hash) {
        candidate = this.sortedHashes[mid];
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    return this.ring.get(candidate);
  }
}
