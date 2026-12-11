import { MongoClient } from 'mongodb';
import { auditEvent, newQuote } from './workflow.js';

export async function openQuoteStore() {
  const name = process.env.MONGODB_DB || 'ridgeline_demo';
  const client = new MongoClient(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017', {
    serverSelectionTimeoutMS: 5000,
  });
  try {
    await client.connect();
  } catch (error) {
    await client.close();
    throw error;
  }
  return { client, name, quotes: client.db(name).collection('quotes') };
}

export async function insertProcessedQuotes(quotes, drafts, results) {
  if (results.length === 0) return 0;
  const operations = results.map((routing, index) => ({
    updateOne: {
      filter: { _id: routing.draft_id },
      update: { $setOnInsert: newQuote(drafts[index], routing) },
      upsert: true,
    },
  }));
  const result = await quotes.bulkWrite(operations, { ordered: false });
  return result.upsertedCount;
}

export function changeStage(quotes, quote, actor, transition) {
  const { stage, action, ...details } = transition;
  const event = auditEvent({
    actor: actor.approver_id,
    action,
    version: quote.version,
    before: quote.stage,
    after: stage,
    ...details,
  });
  return quotes.findOneAndUpdate(
    { _id: quote.draft_id, version: quote.version, stage: quote.stage },
    { $set: { stage }, $push: { audit_history: event } },
    { returnDocument: 'after', projection: { _id: 0 } },
  );
}
