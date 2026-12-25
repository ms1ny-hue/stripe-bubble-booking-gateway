import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
export const catalog=Object.freeze({
 'photo-am':{label:'Photography studio • morning',amount:8500,currency:'usd'},
 'studio-pm':{label:'Photography studio • afternoon',amount:9500,currency:'usd'},
 'workshop-am':{label:'Design workshop • morning',amount:4500,currency:'usd'},
 'equipment-pm':{label:'Equipment pickup • afternoon',amount:12000,currency:'usd'}
});
export class BookingError extends Error {constructor(code,message,status=409){super(message);this.code=code;this.status=status;}}
const safeId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const activeStates=['held','pending','confirmed'];
const kinds=new Set(['checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.async_payment_failed','checkout.session.expired']);
export class BookingStore {
 constructor(file){
  this.db=new DatabaseSync(file);
  this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS booking(id TEXT PRIMARY KEY,owner TEXT NOT NULL,slot TEXT NOT NULL,request TEXT NOT NULL,amount INTEGER NOT NULL,currency TEXT NOT NULL, label TEXT NOT NULL, state TEXT NOT NULL, session TEXT UNIQUE, url TEXT, expires INTEGER NOT NULL, UNIQUE(owner,request));
  CREATE UNIQUE INDEX IF NOT EXISTS exclusive_slot ON booking(slot) WHERE state IN ('held','pending','confirmed');
  CREATE TABLE IF NOT EXISTS event(id TEXT PRIMARY KEY, booking TEXT NOT NULL REFERENCES booking(id), type TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS audit(seq INTEGER PRIMARY KEY AUTOINCREMENT,booking TEXT NOT NULL REFERENCES booking(id),kind TEXT NOT NULL, note TEXT NOT NULL,created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);`);
 }
 transaction(f){this.db.exec('BEGIN IMMEDIATE');try{const v=f();this.db.exec('COMMIT');return v;}catch(e){this.db.exec('ROLLBACK');throw e;}}
 row(id){return this.db.prepare('SELECT * FROM booking WHERE id=?').get(id)||null;}
 lookup(owner,id){return this.db.prepare('SELECT * FROM booking WHERE owner=? AND id=?').get(owner,id)||null;}
 log(id){return this.db.prepare('SELECT seq,kind,note,created FROM audit WHERE booking=? ORDER BY seq').all(id);}
 append(id,kind,note){this.db.prepare('INSERT INTO audit(booking,kind,note) VALUES(?,?,?)').run(id,kind,note);}
 reserve({owner,slot,request}){
  if(!safeId(owner)||!safeId(request)||request.length<12||!Object.hasOwn(catalog,slot))throw new BookingError('invalid_input','Invalid owner, request or slot',400);
  return this.transaction(()=>{
   const old=this.db.prepare('SELECT * FROM booking WHERE owner=? AND request=?').get(owner,request);
   if(old){if(old.slot!==slot)throw new BookingError('request_conflict','Request ID already belongs to another slot');return old;}
   if(this.db.prepare("SELECT id FROM booking WHERE slot=? AND state IN ('held','pending','confirmed')").get(slot))throw new BookingError('slot_taken','Someone already holds this slot');
   const item=catalog[slot],id=randomUUID(),expires=Math.floor(Date.now()/1000)+45*60;
   this.db.prepare("INSERT INTO booking(id,owner,slot,request,amount,currency,label,state,expires) VALUES(?,?,?,?,?,?,?,'held',?)").run(id,owner,slot,request,item.amount,item.currency,item.label,expires);
   this.append(id,'held','Exclusive hold committed before creating Checkout Session');return this.row(id);
  });
 }
 validate(b,s){
  if(!s||s.object!=='checkout.session'||s.livemode!==false||s.mode!=='payment'||typeof s.id!=='string'||!s.id.startsWith('cs_test_')||s.metadata?.booking_id!==b.id||s.client_reference_id!==b.id||s.amount_total!==b.amount||s.currency!==b.currency||(b.session&&b.session!==s.id))throw new BookingError('session_mismatch','Session does not match persisted booking');
 }
 bind(id,s){
  return this.transaction(()=>{let b=this.row(id);if(!b)throw new BookingError('unknown_booking','Unknown booking',404);this.validate(b,s);
   this.db.prepare('UPDATE booking SET session=?, url=COALESCE(url,?) WHERE id=?').run(s.id,s.url||null,id);
   if(!b.session)this.append(id,'checkout_created','Stripe session ID bound to original booking');return this.row(id);});
 }
 apply(e){
  if(!kinds.has(e.type))return {ignored:true};
  if(e.livemode!==false||!safeId(e.id))throw new BookingError('invalid_event','Only valid sandbox events accepted',400);
  return this.transaction(()=>{
   const s=e.data?.object;
   const id=s?.metadata?.booking_id;
   // Checkout sessions of other products on the same Stripe account land here too. A 404 would make Stripe send them again for days.
   if(id===undefined&&s?.object==='checkout.session')return {ignored:true};
   if(!safeId(id))throw new BookingError('unknown_booking','Missing booking reference',404);
   let b=this.row(id);
   if(!b)throw new BookingError('unknown_booking','Booking not found',404);
   this.validate(b,s);
   if(this.db.prepare('SELECT id FROM event WHERE id=?').get(e.id))return {state:b.state,duplicate:true};
   if(!b.session)this.db.prepare('UPDATE booking SET session=? WHERE id=?').run(s.id,b.id);
   let next=b.state,note='Ignored stale or non-authoritative transition';
   if(e.type==='checkout.session.completed'&&s.status==='complete'&&s.payment_status==='unpaid'&&b.state==='held'){next='pending';note='Checkout complete; payment still pending';}
   if((e.type==='checkout.session.completed'||e.type==='checkout.session.async_payment_succeeded')&&s.status==='complete'&&s.payment_status==='paid'){
    if(activeStates.includes(b.state)&&b.state!=='confirmed'){next='confirmed';note='Verified payment, matching terms and booking confirmed';}
    else if(['expired','failed','review'].includes(b.state)){next='review';note='Late successful payment after release. Staff must resolve manually; slot not granted.';}
   }
   if(e.type==='checkout.session.expired'&&s.status==='expired'&&s.payment_status==='unpaid'&&b.state==='held'){next='expired';note='Stripe confirmed expired unpaid checkout; slot released';}
   if(e.type==='checkout.session.async_payment_failed'&&s.status==='complete'&&s.payment_status==='unpaid'&&['held','pending'].includes(b.state)){next='failed';note='Stripe confirmed delayed payment failure; slot released';}
   this.db.prepare('INSERT INTO event(id,booking,type) VALUES(?,?,?)').run(e.id,b.id,e.type);
   if(next!==b.state)this.db.prepare('UPDATE booking SET state=? WHERE id=?').run(next,b.id);
   this.append(b.id,next===b.state?'ignored':next,note);
   return {state:next,duplicate:false};
  });
 }
 /** Holds and pending payments whose payment page must have ended by now. Each one needs a look at Stripe: a message was lost, or the page was never created. */
 overdue(now=Math.floor(Date.now()/1000),grace=120){return this.db.prepare("SELECT * FROM booking WHERE state IN ('held','pending') AND expires<?").all(now-grace);}
 /** Stripe has said that it never created a page for this hold, so nobody can pay on one. */
 neverOpened(id){return this.transaction(()=>{const b=this.row(id);if(b?.state!=='held'||b.session)return b;this.db.prepare("UPDATE booking SET state='expired' WHERE id=?").run(id);this.append(id,'expired','Stripe has no Checkout session for this hold; slot released');return this.row(id);});}
}
