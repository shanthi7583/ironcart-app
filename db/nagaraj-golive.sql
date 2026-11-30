-- Everything agreed with Nagaraj N P, in one file.
-- Run in the Supabase SQL editor. Safe to run more than once.
--
-- 1. His price board as the whole catalogue, in a single category
-- 2. His UPI and his number, so customers pay and ring him
-- 3. The welcome discount and the speed markups off
--
-- To go back to PressGo's own catalogue, run restore-pressgo-prices.sql. That file does
-- not restore the settings below -- those are changed from the admin panel.


-- 1. THE CATALOGUE ----------------------------------------------------------
-- One category. Eighteen items split across Light Weight, Medium/Heavy and Household
-- left three sparse lists and made the catalogue look half-finished -- a customer
-- picking a category saw five items and assumed the rest were missing. With one
-- category there is one list and everything in it.
--
-- An item still appears only under the services his board quotes, so most carry ironing
-- alone and some only dry cleaning. Nothing offers a price he never gave.

delete from public.prices where category <> 'system';

insert into public.prices (category, item_name, price, service_type) values
  ('All Items', 'Shirt',                   10,   'Ironing'),
  ('All Items', 'Shirt',                   30,   'Laundry'),
  ('All Items', 'Shirt',                   125,  'Dry Cleaning'),
  ('All Items', 'Pant',                    10,   'Ironing'),
  ('All Items', 'Pant',                    30,   'Laundry'),
  ('All Items', 'Pant',                    125,  'Dry Cleaning'),
  ('All Items', 'Ladies Dress',            10,   'Ironing'),
  ('All Items', 'Kurta & Pyjama',          10,   'Ironing'),
  ('All Items', 'Children''s Pant & Shirt', 10,  'Ironing'),
  ('All Items', 'Jubba',                   10,   'Ironing'),
  ('All Items', 'Ladies Long Top',         15,   'Ironing'),
  ('All Items', 'Ladies Long Top',         200,  'Dry Cleaning'),
  ('All Items', 'Vel (Honi)',              10,   'Ironing'),
  ('All Items', 'Pillow Cover',            10,   'Ironing'),
  ('All Items', 'Saree',                   50,   'Ironing'),
  ('All Items', 'Saree',                   350,  'Dry Cleaning'),
  ('All Items', 'Suit Pair',               100,  'Ironing'),
  ('All Items', 'Suit Pair',               350,  'Dry Cleaning'),
  ('All Items', 'Langa',                   500,  'Dry Cleaning'),
  ('All Items', 'Panche (Dhoti)',          150,  'Dry Cleaning'),
  ('All Items', 'Jarkin (Jacket)',         150,  'Dry Cleaning'),
  ('All Items', 'Bed Cover',               40,   'Ironing'),
  ('All Items', 'Bed Cover',               150,  'Laundry'),
  ('All Items', 'Single Blanket',          300,  'Dry Cleaning'),
  ('All Items', 'Carpet (Mat)',            1000, 'Dry Cleaning'),
  ('All Items', 'Curtain',                 350,  'Dry Cleaning');


-- 2. WHO GETS PAID AND WHO GETS RUNG ----------------------------------------
-- Stored in the icon column, as "phone|value" -- that is how the app has always kept
-- these, and the admin panel writes them the same way.
--
-- Send 1 rupee to nagarajannp253@okhdfcbank and check the name that comes back before
-- a customer pays it. A mistyped UPI address either fails or quietly pays a stranger.

update public.prices
   set icon = '9964466253|nagarajannp253@okhdfcbank'
 where category = 'system' and item_name = 'upi_details';

update public.prices
   set icon = '9964466253|9964466253'
 where category = 'system' and item_name = 'support_contact';


-- 3. NO DISCOUNTS, NO SPEED MARKUPS -----------------------------------------
-- He wants neither. The 25% welcome discount was a quarter off every new customer's
-- first order, and Express and Urgent were charging double and triple for speeds his
-- board has no rate for at all -- a customer tapping Express paid 20 rupees for a
-- 10 rupee shirt. All three now sit at zero. Free delivery above 250 and GST at zero
-- are left as they were.

update public.prices
   set icon = '{"welcomePercent":0,"welcomeMinOrder":150,"freeDeliveryAbove":250,"deliveryFee":0,"expressMarkup":0,"urgentMarkup":0,"primeEnabled":false,"gstPercent":0}'
 where category = 'system' and item_name = 'pricing_rules';


-- Check it landed: 26 catalogue rows in one category, and the three settings above.
select category, count(*) as rows from public.prices group by category order by category;
select item_name, icon from public.prices where category = 'system' order by item_name;
