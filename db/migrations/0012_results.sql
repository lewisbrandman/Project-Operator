-- What Operator's methods did, measured against a group held back.
-- A list download counts as its send: everyone on it, messaged or held back,
-- is recorded with the day. A person counts once per list in 30 days.
create table if not exists outreach_sends (
  brand_id   uuid not null references brands(id) on delete cascade,
  list_kind  text not null,
  person_ref text not null,
  sent_on    date not null,
  held_back  boolean not null,
  primary key (brand_id, list_kind, person_ref, sent_on)
);
create index if not exists outreach_sends_brand_idx on outreach_sends (brand_id, sent_on);
