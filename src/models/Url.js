import mongoose from 'mongoose';

// Frontier URL document. `normalizedUrl` is unique so MongoDB is the
// final authority on duplicates (the Bloom Filter is only a fast pre-check).
const urlSchema = new mongoose.Schema(
  {
    url: { type: String, required: true },
    normalizedUrl: { type: String, required: true, unique: true, index: true },
    domain: { type: String, required: true, index: true },
    status: {
      type: String,
      enum: ['pending', 'in_progress', 'completed', 'failed'],
      default: 'pending',
      index: true,
    },
    retryCount: { type: Number, default: 0 },
    lastError: { type: String, default: null },
    lastCrawledAt: { type: Date, default: null },
    claimedAt: { type: Date, default: null },
    claimedBy: { type: String, default: null },
  },
  { timestamps: true }
);

// Composite index used by the scheduler when claiming work.
urlSchema.index({ status: 1, createdAt: 1 });

const Url = mongoose.model('Url', urlSchema);
export default Url;
