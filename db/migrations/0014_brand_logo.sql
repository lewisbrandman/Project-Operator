-- Each brand's logo, shown after the Operator wordmark. Kept as a data URL
-- (an SVG, PNG, JPEG or WebP under 200 KB) and only ever drawn with <img>,
-- so an SVG's scripts never run.
alter table brands add column if not exists logo text;

-- The demo brand is labelled by the "Demo data" tag on every page, not its name.
update brands set name = 'Psycho Bunny' where is_demo and name = 'Psycho Bunny (demo numbers)';
