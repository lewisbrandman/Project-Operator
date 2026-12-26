import { describe, expect, it } from "vitest";
import { careTip, DEFAULT_FOLLOW_UP, followUpCsv, shortName, wearLeft, writeFollowUp, type Bought } from "../src/lib/marketing/follow-up";

const PICKS = [
  { handle: "olek-sweatshirt", title: "Olek Embossed Sweatshirt", color: "Pastel Yellow", price: 145, imageUrl: null, url: "https://shop.example/products/olek-sweatshirt" },
  { handle: "devon-polo", title: "Devon Bubble Knit Polo", color: "Pine Needle", price: 115, imageUrl: null, url: "https://shop.example/products/devon-polo" },
];

const ANGUS: Bought = { style: "Angus All Over Flocked Tee", days: 34, message: 1, look: "bold", size: "M", basis: "came_back" };

describe("follow-up email", () => {
  it("counts the wear left in whole years, then days", () => {
    expect(wearLeft(143, 10)).toEqual({ years: 9, days: 222 });
    expect(wearLeft(0, 1)).toEqual({ years: 1, days: 0 });
    expect(wearLeft(5000, 10)).toEqual({ years: 0, days: 0 });
  });

  it("calls a style by its own name when it has one", () => {
    expect(shortName("Angus All Over Flocked Tee")).toBe("Angus");
    expect(shortName("Classic Pique Polo")).toBe("Classic Pique Polo");
    expect(careTip("Angus All Over Flocked Tee")).toMatch(/inside out/);
    expect(careTip("Lenny Johnny Collar Sweater")).toMatch(/Fold it/);
  });

  it("writes the note from the merchandising team, with what buyers of the style came back for", () => {
    const s = { ...DEFAULT_FOLLOW_UP, senderName: "Alex Chen", senderEmail: "alex@example.com" };
    const e = writeFollowUp(s, "Psycho Bunny", ANGUS, PICKS);
    expect(e.subject).toBe("What Angus owners buy next");
    expect(e.greeting).toBe("Hi {{ first_name }},");
    expect(e.paragraphs[0]).toBe(
      "It's been 34 days since you took home the Angus All Over Flocked Tee, and we wanted to say thank you properly. Not a quiet choice. We love that.",
    );
    expect(e.paragraphs[1]).toContain("Of everyone who chose the Angus, these two are what they came back for. Both are in stock in your size, M.");
    expect(e.closing[0]).toMatch(/^No pressure at all\. If neither feels like you/);
    expect(e.closing[1]).toBe("Thank you for wearing us.");
    expect(e.signoff).toEqual(["Alex Chen", "Merchandising, Psycho Bunny"]);
    expect(e.ps).toBe("P.S. By our count your Angus has 9 years and 331 days of wear left. Wash it inside out and skip the dryer, and it'll beat that. It could use some company, though.");
    expect(e.from).toBe("Alex Chen, Psycho Bunny");
  });

  it("says the picks match their look when buyers of the style are too few, and keeps the second note short", () => {
    const style = writeFollowUp(DEFAULT_FOLLOW_UP, "Psycho Bunny", { ...ANGUS, basis: "style", look: "classic", style: "Classic Pique Polo" }, PICKS.slice(0, 1));
    expect(style.subject).toBe("Picked for a Classic Pique Polo owner");
    expect(style.paragraphs[0]).toContain("It's the one people keep for years");
    expect(style.paragraphs[1]).toContain("I picked this one for the same eye that chose the Classic Pique Polo. It's in stock in your size, M.");
    const second = writeFollowUp({ ...DEFAULT_FOLLOW_UP, joke: false }, "Psycho Bunny", { ...ANGUS, days: 60, message: 2 }, PICKS);
    expect(second.subject).toBe("Still thinking of you (and your Angus)");
    expect(second.paragraphs[1]).toContain("Both are still in stock in your size, M.");
    expect(second.ps).toBeNull();
    expect(writeFollowUp({ ...DEFAULT_FOLLOW_UP, subject: "For your {short}" }, "Psycho Bunny", ANGUS, PICKS).subject).toBe("For your Angus");
  });

  it("puts held-back customers in the file without a note, and links each pick", () => {
    const due = [
      { ref: "gid://shopify/Customer/7", number: "7", firstOrderAt: new Date(), days: 34, message: 1 as const, style: "Angus All Over Flocked Tee", look: "bold" as const, size: "M", picks: ["olek-sweatshirt"], basis: "came_back" as const, heldBack: false, value: 100 },
      { ref: "gid://shopify/Customer/8", number: "8", firstOrderAt: new Date(), days: 34, message: 1 as const, style: "Angus All Over Flocked Tee", look: "bold" as const, size: "L", picks: [], basis: "style" as const, heldBack: true, value: 90 },
    ];
    const e = writeFollowUp(DEFAULT_FOLLOW_UP, "Psycho Bunny", ANGUS, PICKS.slice(0, 1));
    const csv = followUpCsv(due, new Map([["gid://shopify/Customer/7", e]]));
    const records = csv.trim().split(/\n(?=\d+,)/);
    expect(records[0]).toBe("shopify_customer_id,group,message,days_since_order,style,look,size,pick_1,pick_2,pick_3,from_name,from_email,subject,preview,body");
    expect(records[1]!.startsWith("7,send,1,34,Angus All Over Flocked Tee,bold,M,olek-sweatshirt,,,")).toBe(true);
    expect(records[1]).toContain("- Olek Embossed Sweatshirt: https://shop.example/products/olek-sweatshirt");
    expect(records[1]).toContain('"Hi {{ first_name }},');
    expect(records[2]).toBe("8,hold_back,1,34,Angus All Over Flocked Tee,bold,L,,,,,,,,");
    expect(csv).not.toContain("@");
  });
});
