import { describe, expect, it } from "vitest";
import { DEFAULT_FOLLOW_UP, followUpCsv, plainName, shortName, wearLeft, writeFollowUp, type Bought } from "../src/lib/marketing/follow-up";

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

  it("calls the piece what a customer calls it, not its style name", () => {
    expect(shortName("Angus All Over Flocked Tee")).toBe("Angus");
    expect(plainName("Angus All Over Flocked Tee")).toEqual({ item: "tee", plural: false });
    expect(plainName("Classic Pique Polo")).toEqual({ item: "polo", plural: false });
    expect(plainName('Garry Jacquard Sweatshorts 8"')).toEqual({ item: "shorts", plural: true });
    expect(plainName("Terrence Brushed Fleece Jogger")).toEqual({ item: "joggers", plural: true });
    expect(plainName("Kaysen Print Swim Trunks")).toEqual({ item: "swim trunks", plural: true });
    expect(plainName("Haiden Relaxed Zip Hoodie")).toEqual({ item: "hoodie", plural: false });
  });

  it("writes three lines from the merchandising team: thanks, their view, an offer to help", () => {
    const s = { ...DEFAULT_FOLLOW_UP, senderName: "Alex Chen", senderEmail: "alex@example.com" };
    const e = writeFollowUp(s, "Psycho Bunny", ANGUS, PICKS);
    expect(e.subject).toBe("From the Psycho Bunny merchandising team");
    expect(e.preview).toBe("Two picks in your size.");
    expect(e.greeting).toBe("Hi {{ first_name }},");
    expect(e.paragraphs).toEqual([
      "Thanks for picking up the tee 34 days ago. How's it wearing?",
      "Our view on the merchandising team is that people who buy the tee come back for these two. Both are in your size.",
      "If something else catches your eye, even if it isn't showing in your size online, let us know and we'll see if we can make it work.",
    ]);
    expect(e.paragraphs.join(" ")).not.toMatch(/Angus/);
    expect(e.closing).toEqual([]);
    expect(e.signoff).toEqual(["Alex Chen", "Merchandising, Psycho Bunny"]);
    expect(e.ps).toBeNull();
    expect(writeFollowUp({ ...s, joke: true }, "Psycho Bunny", ANGUS, PICKS).ps).toBe("P.S. By our count it has 9 years and 331 days left in it.");
    expect(e.from).toBe("Alex Chen, Psycho Bunny");
  });

  it("says less when the picks follow the look, keeps the second note to a check-in, and takes a set subject", () => {
    const style = writeFollowUp(DEFAULT_FOLLOW_UP, "Psycho Bunny", { ...ANGUS, basis: "style", style: "Classic Pique Polo" }, PICKS.slice(0, 1));
    expect(style.subject).toBe("From the Psycho Bunny merchandising team");
    expect(style.paragraphs[1]).toBe("Our view on the merchandising team is that this one goes well with it. It's in your size.");
    const shorts = writeFollowUp(DEFAULT_FOLLOW_UP, "Psycho Bunny", { ...ANGUS, style: 'Garry Jacquard Sweatshorts 8"' }, PICKS);
    expect(shorts.paragraphs[0]).toBe("Thanks for picking up the shorts 34 days ago. How are they wearing?");
    const mine = writeFollowUp({ ...DEFAULT_FOLLOW_UP, aboutMe: "Mine's the burgundy one" }, "Psycho Bunny", ANGUS, PICKS);
    expect(mine.paragraphs[0]).toBe("Thanks for picking up the tee 34 days ago. How's it wearing? Mine's the burgundy one.");
    const second = writeFollowUp({ ...DEFAULT_FOLLOW_UP, joke: true }, "Psycho Bunny", { ...ANGUS, days: 60, message: 2 }, PICKS);
    expect(second.subject).toBe("Checking in, from the Psycho Bunny merchandising team");
    expect(second.paragraphs.slice(0, 2)).toEqual([
      "It's been 60 days since you picked up the tee. Still going strong?",
      "Our view on the merchandising team is that people who buy the tee come back for these two. Both are still in your size.",
    ]);
    expect(second.ps).toBeNull();
    expect(writeFollowUp({ ...DEFAULT_FOLLOW_UP, subject: "For your {item}" }, "Psycho Bunny", ANGUS, PICKS).subject).toBe("For your tee");
  });

  it("puts held-back customers in the file without a note, and links each pick", () => {
    const due = [
      { ref: "gid://shopify/Customer/7", number: "7", firstOrderAt: new Date(), days: 34, message: 1 as const, style: "Angus All Over Flocked Tee", look: "bold" as const, size: "M", picks: ["olek-sweatshirt"], basis: "came_back" as const, buyers: 1412, heldBack: false, value: 100 },
      { ref: "gid://shopify/Customer/8", number: "8", firstOrderAt: new Date(), days: 34, message: 1 as const, style: "Angus All Over Flocked Tee", look: "bold" as const, size: "L", picks: [], basis: "style" as const, buyers: null, heldBack: true, value: 90 },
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
