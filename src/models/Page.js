import mongoose from 'mongoose';

// A successfully (or partially) crawled webpage.
const pageSchema = new mongoose.Schema(
  {
    url: { type: String, required: true, unique: true, index: true },
    normalizedUrl: { type: String, required: true, unique: true, index: true },
    domain: { type: String, required: true, index: true },
    title: { type: String, default: '' },
    description: { type: String, default: '' },
    headings: { type: [String], default: [] },
    content: { type: String, default: '' },
    outgoingLinks: { type: [String], default: [] },
    httpStatus: { type: Number, default: 0 },
    crawledAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

// text index as a fallback for basic keyword queries
pageSchema.index({ title: 'text', description: 'text', content: 'text' });

const Page = mongoose.model('Page', pageSchema);
export default Page;
