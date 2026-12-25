// Finds holds that should be over and asks Stripe what happened. Run it every few minutes.
// Two things can leave a slot held for good: a lost message, and a hold whose payment page was never created.
import {randomUUID} from 'node:crypto';
export async function sweep({store,gateway,now=Math.floor(Date.now()/1000)}){
 const out=[];
 for(const b of store.overdue(now)){
  try{
   let id=b.session;
   if(!id){
    // Retry only within the documented idempotency retention window. A validation error is not proof
    // that a session never existed. Preserve the exclusive hold for explicit manual reconciliation.
    if(now-(b.expires-45*60)>=23*3600){console.error('Booking requires manual review:',b.id);out.push({id:b.id,state:'manual_review'});continue;}
    try{id=(await gateway.create(b)).id;}catch(e){console.error('Booking requires manual review:',b.id);out.push({id:b.id,state:'manual_review'});continue;}
   }
   const s=await gateway.retrieve(id);
   if(s.status==='open')continue;
   out.push({id:b.id,state:store.apply({id:'sweep_'+randomUUID(),type:s.status==='expired'?'checkout.session.expired':'checkout.session.completed',livemode:s.livemode,data:{object:s}}).state});
  }catch(e){console.error('Could not settle a hold; will try again',e?.code||e?.type||'unknown');}
 }
 return out;
}
