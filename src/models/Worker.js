import mongoose from 'mongoose';

// Simple worker registry (optional bookkeeping). Keep it lightweight.
const workerSchema = new mongoose.Schema(
  {
    workerId: { type: String, required: true, unique: true },
    queueName: { type: String, default: '' },
    status: { type: String, enum: ['idle', 'busy', 'offline'], default: 'idle' },
    lastHeartbeat: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

const Worker = mongoose.model('Worker', workerSchema);
export default Worker;
