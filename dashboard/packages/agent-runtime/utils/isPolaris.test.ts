import { beforeEach, describe, expect, it } from "vitest";
import { botIdentity, isPolaris, learnAppIdentity } from "./isPolaris.ts";

const answering = (viewer: unknown) => ({ graphql: async () => ({ viewer }) });

beforeEach(() => learnAppIdentity(answering(null)));

describe("which login is ours", () => {
  it("is the app GitHub says this run acts as, whatever it is called", async () => {
    expect(isPolaris("acme-reviews[bot]")).toBe(false);
    await learnAppIdentity(answering({ login: "acme-reviews[bot]", databaseId: 42 }));
    // REST writes the suffix and GraphQL leaves it out.
    expect(isPolaris("acme-reviews[bot]")).toBe(true);
    expect(isPolaris("Acme-Reviews")).toBe(true);
    expect(isPolaris("polaris[bot]")).toBe(true);
    expect(isPolaris("dana")).toBe(false);
    expect(isPolaris(null)).toBe(false);
    expect(botIdentity()).toEqual({
      name: "acme-reviews[bot]",
      email: "42+acme-reviews[bot]@users.noreply.github.com"
    });
  });

  it("is never the person whose token the run was given", async () => {
    await learnAppIdentity(answering({ login: "dana", databaseId: 7 }));
    expect(isPolaris("dana")).toBe(false);
  });

  it("names nobody's account while GitHub does not say", async () => {
    await learnAppIdentity({
      graphql: async () => {
        throw new Error("down");
      }
    });
    expect(botIdentity()).toEqual({
      name: "polaris[bot]",
      email: "polaris[bot]@users.noreply.github.com"
    });
  });
});
