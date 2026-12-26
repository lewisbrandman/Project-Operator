-- A brand's home country decides which banks it sees (Canada: the Big Six; US: the big US banks).
alter table brands add column if not exists country text;
update brands set country = 'CA' where is_demo and country is null;

-- Public detail from the research: why an entry is worth a look, who it makes for, how big it is.
alter table directory_suppliers add column if not exists why text;
alter table directory_suppliers add column if not exists customers text[] not null default '{}';
alter table directory_suppliers add column if not exists scale text;
alter table capital_sources add column if not exists why text;

-- Cash on hand, entered by the brand on Finance, for the no-borrowing case. Private to the brand.
alter table brands add column if not exists cash_on_hand numeric;
