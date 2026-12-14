import "server-only";
import type { PubSub } from "@google-cloud/pubsub";
import { log } from "@/lib/log";
import { notifyConfig } from "./config-server";
import type { NotifyEvent } from "./events";

/*
 * Producers call publishEvent after something notifiable happens. It's best
 * effort: a failure is logged and never fails the photo post, guestbook
 * entry or index tick that caused it.
 */

let client: PubSub | undefined;

async function pubsub(): Promise<PubSub> {
  if (!client) {
    // Loaded on first use, so pages that never publish don't load gRPC.
    const { PubSub } = await import("@google-cloud/pubsub");
    client = new PubSub();
  }
  return client;
}

/**
 * Publishes `event` to the NOTIFY_TOPIC Pub/Sub topic. Without a topic
 * (local dev), handles it in this process instead, without waiting.
 */
export async function publishEvent(event: NotifyEvent): Promise<void> {
  try {
    const topic = notifyConfig.topic;
    if (!topic) {
      const { handleEvent } = await import("./consume-server");
      void handleEvent(event).catch((err: unknown) => log.warn("Handling a notification event failed", { type: event.type, err }));
      return;
    }
    await (await pubsub())
      .topic(topic)
      .publishMessage({ data: Buffer.from(JSON.stringify(event)), attributes: { type: event.type } });
  } catch (err) {
    log.warn("Couldn't publish a notification event", { type: event.type, err });
  }
}
