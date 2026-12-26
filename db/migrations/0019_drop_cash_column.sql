-- Cash on hand lives with the brand's other Finance settings (finance_policies), not here.
alter table brands drop column if exists cash_on_hand;
