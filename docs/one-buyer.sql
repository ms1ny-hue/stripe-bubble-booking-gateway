-- A database that says no (PostgreSQL). Run the part that fits what you sell.

-- 1. One thing, one buyer: a table at a time, a seat, a last item.
create table hold (
  id         bigint generated always as identity primary key,
  item       text not null,
  customer   text not null,
  state      text not null default 'held' check (state in ('held', 'sold', 'ended')),
  session    text unique
);
-- The rule: among the holds that count, each item may appear once.
create unique index one_buyer on hold (item) where state in ('held', 'sold');

-- When a customer presses Buy. No row comes back? Someone else has it.
insert into hold (item, customer) values ('table-7-friday-8pm', 'ana')
on conflict (item) where state in ('held', 'sold') do nothing
returning id;

-- 2. Start and end times that may not overlap: rooms by night, rentals, visits.
create extension if not exists btree_gist;
create table stay (
  id        bigint generated always as identity primary key,
  room      text not null,
  customer  text not null,
  during    tstzrange not null,
  state     text not null default 'held' check (state in ('held', 'sold', 'ended')),
  exclude using gist (room with =, during with &&) where (state in ('held', 'sold'))
);
-- '[)' means: the end does not count. One guest leaves at 11:00, the next can start at 11:00.
insert into stay (room, customer, during)
values ('room-3', 'ana', tstzrange('2027-02-12 15:00+00', '2027-02-14 11:00+00', '[)'))
on conflict do nothing
returning id;
