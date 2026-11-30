-- WIPE EVERY CUSTOMER AND EVERY ORDER. THIS CANNOT BE UNDONE.
--
-- For handing the shop to someone else. It leaves them an empty board rather than a
-- stranger's customers, and it keeps those customers' names, phone numbers and home
-- addresses out of the hands of a person they never dealt with.
--
-- Read this before running it. There is no way back: Supabase keeps no copy you can
-- restore from, and nothing in the app can rebuild it.
--
--   DELETED   every order, ever -- live, delivered and cancelled
--             every customer account, with wallet balances and referral codes
--             every wallet transaction
--             unfinished payments, and website leads
--
--   KEPT      the price catalogue
--             the UPI address, support number and pricing rules
--
-- Wallet balances go with the customers. Anyone holding credit loses it, so settle
-- with them first -- in cash if need be. The same goes for anyone part-way through a
-- referral.
--
-- BEFORE YOU RUN IT, take a backup you can actually use:
--   Supabase dashboard -> your project -> Database -> Backups
-- A paid plan takes daily backups on its own; on the free plan there may be none at
-- all, in which case export the tables first (Table editor -> each table -> Export CSV).
--
-- If you only want to clear the demo orders and keep real customers, do NOT run this.
-- Delete those few from the admin panel instead: Manage Orders -> Delete on each.

-- Child rows first: wallet history and unfinished payments point at customers.
delete from public.wallet_transactions;
delete from public.pending_orders;
delete from public.orders;
delete from public.customers;

-- Marketing signups from the website form. Nothing depends on these.
delete from public.leads;

-- Should all read 0.
select 'orders' as table_name, count(*) from public.orders
union all select 'customers', count(*) from public.customers
union all select 'wallet_transactions', count(*) from public.wallet_transactions
union all select 'pending_orders', count(*) from public.pending_orders
union all select 'leads', count(*) from public.leads;

-- And the catalogue should be untouched: 26 rows across 18 items, plus 3 system rows.
select category, count(*) as rows from public.prices group by category order by category;
