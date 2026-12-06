import mongoose from 'mongoose';

// Connect to MongoDB Atlas. Retries a few times so a slow Atlas cold start
// does not crash the process immediately.
export async function connectDatabase(retries = 5, delayMs = 3000) {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI is not set. Add it to your .env file.');
  }

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await mongoose.connect(uri);
      console.log('[db] Connected to MongoDB Atlas');
      return mongoose.connection;
    } catch (err) {
      console.error(`[db] Connection failed (attempt ${attempt}/${retries}): ${err.message}`);
      if (attempt === retries) throw err;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

export function disconnectDatabase() {
  return mongoose.disconnect();
}
