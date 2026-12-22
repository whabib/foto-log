import { describe, expect, it } from "vitest";
import { didOfAtUri, eventKey, freshEnough, parseEvent, parsePushBody } from "./events";

const alice = "did:plc:alice234567890abcdefghij";
const group = "did:plc:group234567890abcdefghij";
const at = "2026-12-11T12:00:00.000Z";

describe("parseEvent", () => {
  it("reads each kind", () => {
    expect(parseEvent({ type: "friend_photo", actorDid: alice, rkey: "2026-12-11-01", at })).toEqual({
      type: "friend_photo",
      actorDid: alice,
      rkey: "2026-12-11-01",
      at,
    });
    expect(parseEvent({ type: "group_photo", groupDid: group, actorDid: alice, rkey: "2026-12-11-03", at })?.type).toBe("group_photo");
    expect(
      parseEvent({
        type: "photo_comment",
        actorDid: alice,
        ownerDid: group,
        postRkey: "3lbxyz",
        commentUri: `at://${alice}/app.bsky.feed.post/3lbabc`,
        text: "Nice!",
        at,
      })?.type,
    ).toBe("photo_comment");
  });

  it("drops unknown fields", () => {
    expect(parseEvent({ type: "friend_photo", actorDid: alice, rkey: "2026-12-11-01", at, extra: 1 })).not.toHaveProperty("extra");
  });

  it("refuses anything malformed", () => {
    expect(parseEvent(null)).toBeNull();
    expect(parseEvent({ type: "nope", actorDid: alice, rkey: "x", at })).toBeNull();
    expect(parseEvent({ type: "friend_photo", actorDid: "alice", rkey: "2026-12-11-01", at })).toBeNull();
    expect(parseEvent({ type: "friend_photo", actorDid: alice, rkey: "a/b", at })).toBeNull();
    expect(parseEvent({ type: "friend_photo", actorDid: alice, rkey: "2026-12-11-01", at: "never" })).toBeNull();
    expect(parseEvent({ type: "group_photo", actorDid: alice, rkey: "2026-12-11-01", at })).toBeNull();
    const comment = { type: "photo_comment", actorDid: alice, ownerDid: group, postRkey: "3l", commentUri: `at://${alice}/app.bsky.feed.post/3l`, text: "hi", at };
    expect(parseEvent({ ...comment, commentUri: "https://example.com" })).toBeNull();
    expect(parseEvent({ ...comment, text: "x".repeat(3001) })).toBeNull();
    expect(parseEvent({ ...comment, text: 5 })).toBeNull();
  });
});

describe("parsePushBody", () => {
  it("reads the base64 message data", () => {
    const event = { type: "friend_photo", actorDid: alice, rkey: "2026-12-11-01", at };
    const body = { message: { data: Buffer.from(JSON.stringify(event)).toString("base64"), messageId: "1" }, subscription: "s" };
    expect(parsePushBody(body)).toEqual(event);
  });

  it("refuses bodies without a valid event", () => {
    expect(parsePushBody(null)).toBeNull();
    expect(parsePushBody({ message: {} })).toBeNull();
    expect(parsePushBody({ message: { data: Buffer.from("not json").toString("base64") } })).toBeNull();
  });
});

describe("eventKey", () => {
  it("names the photo or the comment", () => {
    expect(eventKey({ type: "friend_photo", actorDid: alice, rkey: "2026-12-11-01", at })).toBe(
      `friend_photo:at://${alice}/com.foto-log.photo/2026-12-11-01`,
    );
    expect(eventKey({ type: "group_photo", groupDid: group, actorDid: alice, rkey: "2026-12-11-02", at })).toBe(
      `group_photo:at://${group}/com.foto-log.photo/2026-12-11-02`,
    );
  });

  it("is the same whichever producer saw it", () => {
    const a = eventKey({ type: "group_photo", groupDid: group, actorDid: alice, rkey: "2026-12-11-02", at });
    const b = eventKey({ type: "group_photo", groupDid: group, actorDid: group, rkey: "2026-12-11-02", at: "2026-12-11T12:00:05Z" });
    expect(a).toBe(b);
  });
});

describe("freshEnough", () => {
  const now = new Date("2026-12-11T12:00:00Z");
  it("takes photos from the last day only", () => {
    expect(freshEnough("2026-12-11T00:00:00Z", now)).toBe(true);
    expect(freshEnough("2026-12-10T11:59:00Z", now)).toBe(false);
    expect(freshEnough("garbage", now)).toBe(false);
  });
});

describe("comment_reply", () => {
  const bob = "did:plc:bob23456789abcdefghijklm";
  const reply = {
    type: "comment_reply",
    actorDid: alice,
    ownerDid: group,
    postRkey: "3lbxyz",
    parentUri: `at://${bob}/app.bsky.feed.post/3lbparent`,
    commentUri: `at://${alice}/app.bsky.feed.post/3lbreply`,
    text: "Thanks!",
    at,
  };

  it("parses, keyed by the reply", () => {
    const event = parseEvent(reply);
    expect(event).toEqual(reply);
    expect(event && eventKey(event)).toBe(`comment_reply:at://${alice}/app.bsky.feed.post/3lbreply`);
  });

  it("refuses a missing or malformed parent", () => {
    expect(parseEvent({ ...reply, parentUri: undefined })).toBeNull();
    expect(parseEvent({ ...reply, parentUri: "https://bsky.app/x" })).toBeNull();
    expect(parseEvent({ ...reply, text: "x".repeat(3001) })).toBeNull();
  });

  it("finds whose entry was replied to", () => {
    expect(didOfAtUri(reply.parentUri)).toBe(bob);
    expect(didOfAtUri("at://did:web:example.com/app.bsky.feed.post/1")).toBe("did:web:example.com");
    expect(didOfAtUri("https://example.com")).toBeNull();
  });
});
