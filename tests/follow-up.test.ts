import { describe, expect, it } from "vitest";
import { DEFAULT_FOLLOW_UP, followUpCsv, wearLeft, writeFollowUp } from "../src/lib/marketing/follow-up";

const PICKS = [
  { handle: "pique-polo", title: "Pique Polo", color: "Navy", price: 95, imageUrl: null },
  { handle: "crew-tee", title: "Crew Tee", color: "White", price: 55, imageUrl: null },
];

describe("follow-up email", () => {
  it("counts the wear left in whole years, then days", () => {
    expect(wearLeft(143, 10)).toEqual({ years: 9, days: 222 });
    expect(wearLeft(0, 1)).toEqual({ years: 1, days: 0 });
    expect(wearLeft(5000, 10)).toEqual({ years: 0, days: 0 });
  });

  it("writes a short note in days, with two picks and the sender's name", () => {
    const s = { ...DEFAULT_FOLLOW_UP, senderName: "Alex Chen", senderTitle: "Co-founder", senderEmail: "alex@example.com" };
    const e = writeFollowUp(s, "Psycho Bunny", { style: "Flag Tee", days: 143, message: 1 }, PICKS);
    expect(e.subject).toBe("Two to go with your Flag Tee");
    expect(e.greeting).toBe("Hi {{ first_name }},");
    expect(e.paragraphs[0]).toBe(
      "Thank you for shopping with us. It's been 143 days since you picked up the Flag Tee. By our count it has 9 years and 222 days of wear left in it, but it could use some company.",
    );
    expect(e.paragraphs[1]).toBe("Here are two we think suit your style:");
    expect(e.signoff).toEqual(["Alex Chen", "Co-founder, Psycho Bunny"]);
    expect(e.from).toBe("Alex Chen, Psycho Bunny");
  });

  it("leaves the joke out when asked, and marks who it is from until it is set", () => {
    const e = writeFollowUp({ ...DEFAULT_FOLLOW_UP, joke: false }, "Psycho Bunny", { style: "Flag Tee", days: 1, message: 2 }, PICKS.slice(0, 1));
    expect(e.paragraphs[0]).toBe("I wrote a little while back. It's now been 1 day since you picked up the Flag Tee.");
    expect(e.paragraphs[1]).toBe("Here is one we think suits your style:");
    expect(e.signoff).toEqual(["Your name", "Your title, Psycho Bunny"]);
  });

  it("puts held-back customers in the file without a note", () => {
    const due = [
      { ref: "gid://shopify/Customer/7", number: "7", firstOrderAt: new Date(), days: 40, message: 1 as const, style: "Flag Tee", look: "classic" as const, size: "M", picks: ["pique-polo"], heldBack: false, value: 100 },
      { ref: "gid://shopify/Customer/8", number: "8", firstOrderAt: new Date(), days: 40, message: 1 as const, style: "Flag Tee", look: "classic" as const, size: "L", picks: [], heldBack: true, value: 90 },
    ];
    const e = writeFollowUp(DEFAULT_FOLLOW_UP, "Psycho Bunny", { style: "Flag Tee", days: 40, message: 1 }, PICKS.slice(0, 1));
    const csv = followUpCsv(due, new Map([[due[0]!.ref, e]]));
    // The note is one quoted cell, line breaks and all.
    const records = csv.trim().split(/\n(?=\d+,(?:send|hold_back),)/);
    expect(records).toHaveLength(3);
    expect(records[1]!.startsWith("7,send,1,40,Flag Tee,classic,M,pique-polo,,,Your name, Psycho Bunny".replace("Your name, Psycho Bunny", '"Your name, Psycho Bunny"'))).toBe(true);
    expect(records[1]).toContain('"Hi {{ first_name }},');
    expect(records[2]).toBe("8,hold_back,1,40,Flag Tee,classic,L,,,,,,,");
    expect(csv).not.toMatch(/@/);
  });
});
