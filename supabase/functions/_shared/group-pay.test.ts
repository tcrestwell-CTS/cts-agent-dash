import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { buildInvite, buildReport, parsePeople, tourAmountCents, unpaidRsvps } from "./group-pay.ts";

Deno.test("the tour costs a flat $50.00 per person with no card fee", () => {
  assertEquals(tourAmountCents(5000, 1), 5000);
  assertEquals(tourAmountCents(5000, 3), 15000);
  assertEquals(tourAmountCents(5000, 10), 50000);
});

Deno.test("people must be a whole number from 1 to 10", () => {
  assertEquals(parsePeople(1, 10), 1);
  assertEquals(parsePeople(10, 10), 10);
  for (const bad of [0, 11, -1, 2.5, "3", null, undefined, NaN]) assertEquals(parsePeople(bad, 10), null);
});

Deno.test("only yes RSVPs with no payment under the same email count as unpaid", () => {
  const rsvps = [
    { name: "Ann", email: "Ann@Example.com", party_size: 2, attending: true },
    { name: "Bob", email: "bob@example.com", party_size: 1, attending: true },
    { name: "Cy", email: "cy@example.com", party_size: 1, attending: false },
    { name: "Bob again", email: "BOB@example.com", party_size: 1, attending: true },
  ];
  const unpaid = unpaidRsvps(rsvps, [{ email: "ann@example.com" }]);
  assertEquals(unpaid.map((r) => r.email), ["bob@example.com"]);
});

Deno.test("the organizer report lists payers, the total and unpaid yes RSVPs", () => {
  const report = buildReport({
    title: "St. Kitts Island Tour", tripName: "Claire's 60th", reportDate: "2027-01-02",
    payments: [
      { name: "Ann <b>", email: "ann@example.com", people: 2, amount: 100, date: "2027-01-01" },
      { name: "Dee", email: "dee@example.com", people: 1, amount: 50, date: "2027-01-02" },
    ],
    rsvps: [
      { name: "Ann", email: "ann@example.com", party_size: 2, attending: true },
      { name: "Bob", email: "bob@example.com", party_size: 1, attending: true },
    ],
  });
  assertEquals(report.total, 150);
  assertEquals(report.unpaid.map((r) => r.name), ["Bob"]);
  assertStringIncludes(report.html, "Total collected: $150.00");
  assertStringIncludes(report.html, "Ann &lt;b&gt;");
  assertStringIncludes(report.html, "Bob");
});

Deno.test("the pay-link email carries the link, the QR and the per-person price", () => {
  const invite = buildInvite({
    guestName: "Bob", title: "St. Kitts Island Tour", tripName: "Claire's 60th", pricePerPersonCents: 5000,
    link: "https://app.crestwelltravels.com/group/abc/pay", qrUrl: "https://app.crestwelltravels.com/qr.png", agencyName: "Crestwell",
  });
  assertStringIncludes(invite.html, "https://app.crestwelltravels.com/group/abc/pay");
  assertStringIncludes(invite.html, "qr.png");
  assertStringIncludes(invite.subject, "$50.00 per person");
});
