import { expect, test } from "bun:test";
import { RpcSession, createInMemoryRpcPair } from "../src/host/rpc.js";

test("RpcSession dispatches registered handlers and returns results over the transport", async () => {
  const pair = createInMemoryRpcPair();
  const session = new RpcSession({ transport: pair.server, requestTopic: "rpc:req" });
  session.register("ping", (params) => ({ pong: true, echo: params }));
  session.listen();

  const reply = await new Promise<unknown>((resolve) => {
    pair.client.on("rpc:req", (payload) => resolve(payload));
    pair.client.send("rpc:req", { id: "1", method: "ping", params: { x: 1 } });
  });
  expect(reply).toEqual({ id: "1", result: { pong: true, echo: { x: 1 } } });
  session.stop();
});

test("RpcSession reports unknown methods and handler errors", async () => {
  const pair = createInMemoryRpcPair();
  const session = new RpcSession({ transport: pair.server, requestTopic: "rpc:req" });
  session.register("boom", () => {
    throw new Error("kaboom");
  });
  session.listen();
  const replies: unknown[] = [];
  pair.client.on("rpc:req", (payload) => replies.push(payload));

  pair.client.send("rpc:req", { id: "a", method: "missing" });
  pair.client.send("rpc:req", { id: "b", method: "boom" });
  await new Promise((r) => setTimeout(r, 10));
  expect(replies).toContainEqual({ id: "a", error: "unknown method" });
  expect(replies).toContainEqual({ id: "b", error: "kaboom" });
  session.stop();
});

test("RpcSession pushes server messages to subscribers", () => {
  const pair = createInMemoryRpcPair();
  const session = new RpcSession({ transport: pair.server, messageTopic: "rpc:msg" });
  const received: unknown[] = [];
  const unsub = session.onPush((m) => received.push(m));
  pair.client.on("rpc:msg", (m) => received.push(m));
  session.push({ hello: "world" });
  expect(received).toContainEqual({ hello: "world" });
  unsub();
});
