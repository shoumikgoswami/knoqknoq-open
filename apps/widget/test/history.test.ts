import { describe, expect, it } from "vitest";
import { newOwnerReplies, restoreHistory, type Msg } from "../src/chat/history";

const m = (id: string, role: Msg["role"], text: string): Msg => ({ id, role, text, complete: true });

describe("restoring history after a dropped stream", () => {
  const shown = [m("intro", "assistant", "Hi"), m("v-local", "visitor", "What do you charge?"), m("m_2", "assistant", "From $")];

  it("replaces temporary messages instead of repeating them", () => {
    const r = restoreHistory(shown, [m("m_1", "visitor", "What do you charge?"), m("m_2", "assistant", "From $6,000.")], "What do you charge?");
    expect(r.answered).toBe(true);
    expect(r.msgs.map((x) => x.id)).toEqual(["intro", "m_1", "m_2"]);
  });

  it("keeps waiting while the server has the question but no reply", () => {
    expect(restoreHistory(shown, [m("m_1", "visitor", "What do you charge?")], "What do you charge?").answered).toBe(false);
  });

  it("keeps a message the server never received", () => {
    const r = restoreHistory(shown, [], "What do you charge?");
    expect(r.answered).toBe(false);
    expect(r.msgs.at(-1)).toMatchObject({ role: "visitor", text: "What do you charge?" });
  });

  it("finds only new owner replies", () => {
    const server = [m("m_1", "visitor", "a"), m("o_1", "owner", "It is me"), m("o_2", "owner", "Still me")];
    expect(newOwnerReplies([...shown, server[1]!], server).map((x) => x.id)).toEqual(["o_2"]);
  });
});
