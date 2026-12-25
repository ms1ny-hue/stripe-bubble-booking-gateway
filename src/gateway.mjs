export class StripeGateway {
 constructor(stripe,{webhookSecret,returnBase}){
  this.stripe=stripe;this.secret=webhookSecret;this.base=new URL(returnBase);
  if(this.base.protocol!=='https:'&&!(this.base.protocol==='http:'&&['localhost','127.0.0.1'].includes(this.base.hostname)))throw Error('Return base must use HTTPS or loopback HTTP');
  if(this.base.search||this.base.hash||this.base.username||this.base.password)throw Error('Return base cannot have credentials, a query or fragment');
 }
 create(b){
  const success=new URL('booking-success',this.base);
  const cancel=new URL('booking-cancel',this.base);
  return this.stripe.checkout.sessions.create({
   mode:'payment',payment_method_types:['card'],line_items:[{quantity:1,price_data:{currency:b.currency,unit_amount:b.amount,product_data:{name:b.label}}}],
   client_reference_id:b.id,metadata:{booking_id:b.id},
   success_url:success.toString()+'?session_id={CHECKOUT_SESSION_ID}',cancel_url:cancel.toString(),
   expires_at:b.expires
  },{idempotencyKey:'booking_'+b.id});
 }
 retrieve(session){return this.stripe.checkout.sessions.retrieve(session);}
 verify(raw,signature){return this.stripe.webhooks.constructEvent(raw,signature,this.secret);}
}
