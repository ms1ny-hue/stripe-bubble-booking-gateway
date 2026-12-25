import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import Stripe from 'stripe';
import {BookingStore,BookingError,catalog} from './store.mjs';
import {StripeGateway} from './gateway.mjs';
import {sweep} from './sweep.mjs';

export function createApi({store,gateway,bubbleToken}){
 if(typeof bubbleToken!=='string'||bubbleToken.length<32)throw Error('BUBBLE_SERVER_TOKEN must be at least 32 characters');
 const send=(res,status,body)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(body));};
 const auth=h=>{const a=Buffer.from(h||''),b=Buffer.from('Bearer '+bubbleToken);return a.length===b.length&&timingSafeEqual(a,b);};
 const raw=async req=>{let total=0, chunks=[];for await(const chunk of req){total+=chunk.length;if(total>256000)throw new BookingError('body_too_large','Body exceeds limit',413);chunks.push(chunk);}return Buffer.concat(chunks);};
 const parse=async req=>{let b=await raw(req);try{return JSON.parse(b.toString('utf8'));}catch{throw new BookingError('invalid_json','Invalid JSON',400);}};
 const projection=(b,includeUrl=false)=>({booking_id:b.id,slot_id:b.slot,state:b.state,amount_minor:b.amount,currency:b.currency,...(includeUrl&&b.state==='held'?{checkout_url:b.url}:{}),events:store.log(b.id)});
 return createServer(async(req,res)=>{
  try {
   const url=new URL(req.url,'http://localhost');
   if(req.method==='POST'&&url.pathname==='/stripe/webhook'){
    let e;try{e=gateway.verify(await raw(req),req.headers['stripe-signature']);}catch{return send(res,400,{error:'invalid_webhook'});}
    const result=store.apply(e);return send(res,200,result);
   }
   if(!auth(req.headers.authorization))return send(res,401,{error:'unauthorized'});
   if(req.method==='GET'&&url.pathname==='/v1/slots')return send(res,200,{slots:Object.entries(catalog).map(([id,v])=>({id,...v}))});
   if(req.method==='POST'&&url.pathname==='/v1/bookings'){
    const input=await parse(req);let b=store.reserve({owner:input.member_id,slot:input.slot_id,request:input.request_id});
    if(!b.session&&b.state==='held'){
     // On ambiguous provider failure keep the hold. Retry with same request ID; Stripe idempotency key stays stable.
     try {const s=await gateway.create(b);b=store.bind(b.id,s);}catch(err){console.error('Checkout creation/binding needs reconciliation',err?.type||err?.code||'provider_error');return send(res,503,{error:'checkout_unavailable',booking_id:b.id,state:'held',retry_same_request:true});}
    }
    return send(res,200,projection(b,true));
   }
   if(req.method==='POST'&&url.pathname==='/v1/booking-status'){
    const input=await parse(req),b=store.lookup(input.member_id,input.booking_id);
    return b?send(res,200,projection(b)):send(res,404,{error:'not_found'});
   }
   return send(res,404,{error:'not_found'});
  } catch(e){if(!(e instanceof BookingError))console.error('Internal booking error',e?.code||'unknown');return send(res,e instanceof BookingError?e.status:500,{error:e instanceof BookingError?e.code:'internal_error'});}
 });
}

if(import.meta.url===new URL('file://'+process.argv[1]).href){
 const {STRIPE_SECRET_KEY:key,STRIPE_WEBHOOK_SECRET:secret,BUBBLE_SERVER_TOKEN:token,RETURN_BASE_URL:base,PORT='8787',BOOKING_DB_PATH='data/bookings.sqlite'}=process.env;
 if(!/^sk_test_/.test(key||'')||!/^whsec_/.test(secret||'')||!base)throw Error('Sandbox STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, RETURN_BASE_URL required; live keys refused');
 mkdirSync('data',{recursive:true});const store=new BookingStore(BOOKING_DB_PATH);
 const gateway=new StripeGateway(new Stripe(key),{webhookSecret:secret,returnBase:base});
 createApi({store,gateway,bubbleToken:token}).listen(Number(PORT),'127.0.0.1',()=>console.log('Sandbox adapter listening on 127.0.0.1:'+PORT));
 const look=()=>sweep({store,gateway}).catch(e=>console.error('Sweep failed',e?.code||e?.type||'unknown'));look();setInterval(look,5*60*1000).unref();
}
