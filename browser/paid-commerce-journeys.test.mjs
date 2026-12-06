import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import ts from 'typescript';
import { chromium } from 'playwright-core';
import { integrationEnvironment } from './infrastructure.mjs';
import { good, call, register, staff, password } from './wave1-support.mjs';
import { CommerceNotificationWorker } from '../dist/features/payments/commerce-notification.worker.js';

const source=await readFile(new URL('../test/helpers/payment-provider.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace('../../src/features/payments/','../dist/features/payments/');
const mockFile=new URL('../.tmp/wave2-test-provider.mjs',import.meta.url);await writeFile(mockFile,compiled);
const {TestRazorpay}=await import(mockFile.href);

test('Wave 2 ten integrated browser journeys; real apps and PostgreSQL, mocked Razorpay Checkout/API', {timeout:1200000},async t=>{
 const provider=new TestRazorpay();
 const evidence=process.env.BROWSER_EVIDENCE_DIR??path.resolve('.tmp/wave2-browser');await mkdir(evidence,{recursive:true});
 const f=await integrationEnvironment({isolatedPorts:true,paymentProvider:provider});f.renewTokens=true;
 let browser;const steps=[];const errors=[];
 t.after(async()=>{await browser?.close();await f.close();await writeFile(path.join(evidence,'wave2-journeys.json'),JSON.stringify({provider:'MOCKED; no Razorpay sandbox claims',steps,pageErrors:errors},null,2));});
 browser=await chromium.launch({channel:'chrome',headless:true});
 let account=await register(f,'wave2-browser');const admin=await staff(f);
 const product=await good(f,'/admin/catalogue/products',{pair:admin,method:'POST',data:{categoryId: f.category.id, jewelleryGroupIds: [f.jewelleryGroup.id],name:'Wave Two Paid Ring',slug:'wave-two-paid-ring',description:'Disposable paid commerce fixture',metalCategory:'SILVER',fulfilmentType:'MADE_TO_ORDER',status:'ACTIVE',initialVariant:{sku:'WAVE2-RING',netMetalWeight:'2',weightUnit:'GRAM',pricing:{pricingMode:'FIXED',fixedSellingPrice:'25000'}},makingChargeRule:{method:'FIXED_PER_PIECE',chargeValue:'0'}}});
 const context=await browser.newContext();let page=await context.newPage();page.setDefaultTimeout(60000);page.on('pageerror',e=>errors.push(e.name));
 let outcome='captured';let omitCallback=false;
 const script=`window.Razorpay=class {constructor(options){this.options=options;this.events={};window.__checkoutOptions=options;}on(name,callback){this.events[name]=callback;}open(){const modal=document.createElement('div');modal.id='test-checkout';for(const [label,action] of [['Complete test payment',async()=>{const response=await fetch('/__wave2_payment',{method:'POST',body:JSON.stringify({orderId:this.options.order_id})});const result=await response.json();modal.remove();if(result.omit)return;if(result.failed){this.events['payment.failed']?.();return;}this.options.handler(result.response);} ],['Close test checkout',()=>{modal.remove();this.options.modal.ondismiss();}]]){const button=document.createElement('button');button.textContent=label;button.onclick=action;modal.appendChild(button);}document.body.appendChild(modal);}};`;
 await context.route('https://checkout.razorpay.com/v1/checkout.js',route=>route.fulfill({contentType:'application/javascript',body:script}));
 await context.route('**/__wave2_payment',async route=>{
  const {orderId}=route.request().postDataJSON();const p=provider.add(orderId,outcome);
  await route.fulfill({json:{failed:outcome==='failed',omit:omitCallback,response:provider.response({providerOrderId:orderId},p)}});
 });
 const ac=await browser.newContext();const ap=await ac.newPage();ap.setDefaultTimeout(60000);ap.on('pageerror',e=>errors.push(e.name));
 const journey=async(name,work)=>t.test(name,{skip:process.env.WAVE2_RECONCILIATION_ONLY==='true'&&!name.startsWith('J10')},async()=>{const start=Date.now();try{await work();steps.push({name,status:'PASS',durationMs:Date.now()-start});}catch(e){steps.push({name,status:'FAIL',category:e.name});await page.screenshot({path:path.join(evidence,`failed-${steps.length}.png`),fullPage:true}).catch(()=>{});await ap.screenshot({path:path.join(evidence,`failed-admin-${steps.length}.png`),fullPage:true}).catch(()=>{});throw e;}finally{await writeFile(path.join(evidence,'wave2-journeys.json'),JSON.stringify({provider:'MOCKED',steps},null,2));}});
 const summary=(id)=>good(f,`/customer/orders/${id}/payments`,{pair:account.pair});
 const own=async()=>{
  await good(f,'/customer/cart',{pair:account.pair,method:'POST'});
  await good(f,'/customer/cart/items',{pair:account.pair,method:'POST',data:{variantId:product.variants[0].id,quantity:1}});
  const input={fulfilmentMethod:'SHOWROOM_PICKUP',contact:{recipientName:'Paid Customer',phone:'+919876543210',email:account.email}};
  const preview=await good(f,'/customer/checkout/preview',{pair:account.pair,method:'POST',data:input});
  const order=await good(f,'/customer/checkout/confirm',{pair:account.pair,method:'POST',headers:{'idempotency-key':randomUUID()},data:{...input,priceAcknowledgementToken:preview.priceAcknowledgement.token}});
  return {order};
 };
 const open=async id=>{if(!customerLoggedIn)await loginCustomer();await page.goto(f.store+'/account/orders/'+id,{waitUntil:'commit'});await page.getByRole('heading',{name:'Payment and refunds',exact:true}).waitFor();await page.getByRole('button',{name:/secure.*payment|Pay securely/}).waitFor();};
 const pay=async()=>{await page.getByRole('button',{name:/Retry secure payment|Pay securely with Razorpay/}).click();await page.getByRole('button',{name:'Complete test payment',exact:true}).click();};
 const paid=()=>page.getByRole('status').filter({hasText:'Your full payment has been securely verified.'}).waitFor();
 let customerLoggedIn=false;
 const loginCustomer=async()=>{
  const response=await context.request.post(f.store+'/api/account/auth/login',{timeout:120000,headers:{origin:f.store},data:{email:account.email,password}});
  assert.equal(response.status(),200);customerLoggedIn=true;
 };
 const loginAdmin=async()=>{await ap.goto(f.admin+'/login',{waitUntil:'commit'});await ap.getByLabel('Email address').filter({visible:true}).fill(f.user.email);await ap.getByLabel('Password').filter({visible:true}).fill(f.password);await ap.getByRole('button',{name:'Sign in',exact:true}).click();await ap.getByRole('link',{name:'Payments',exact:true}).waitFor();};
 const refundUI=async(c,amount,reason)=>{
  await ap.goto(f.admin+'/orders/'+c.order.orderId,{waitUntil:'commit'});await ap.getByRole('heading',{name:'Payment management',exact:true}).waitFor();
  const s=await summary(c.order.orderId);await ap.getByLabel('Captured payment',{exact:true}).selectOption(s.attempts.find(p=>p.capturedAt).id);
  await ap.getByLabel('Refund amount (INR)',{exact:true}).fill(amount);await ap.getByLabel('Refund reason',{exact:true}).fill(reason);
  await ap.getByRole('button',{name:'Review refund',exact:true}).click();await ap.getByRole('group',{name:'Confirm refund'}).waitFor();
  await ap.getByRole('button',{name:'Confirm refund',exact:true}).click();await ap.getByText('Provider response unconfirmed',{exact:false}).waitFor({state:'hidden'});
  await ap.getByRole('button',{name:'Review refund',exact:true}).waitFor();
 };
 await loginAdmin();
 if(process.env.WAVE2_RECONCILIATION_ONLY==='true') await loginCustomer();
 let first, partial;
 await journey('J1 successful full payment from guest cart/checkout through verified Backend, Admin and one notification',async()=>{
  await page.goto(f.store+'/products/'+product.slug,{waitUntil:'commit'});await page.getByRole('button',{name:'Add to bag',exact:true}).click();await page.getByRole('link',{name:'View bag',exact:true}).click();await page.getByRole('link',{name:'Proceed to checkout',exact:true}).click();
  await page.getByLabel('Recipient name',{exact:true}).fill('Paid Customer');await page.getByLabel('Phone with country code',{exact:true}).fill('+919876543210');await page.getByLabel('Email (optional)',{exact:true}).fill(account.email);
  await page.getByRole('button',{name:'Validate checkout preview',exact:true}).click();await page.getByRole('button',{name:'Confirm order',exact:true}).click();
  await page.getByRole('heading',{name:/Order received/}).waitFor();first=(await(await context.request.get(f.store+'/api/checkout/attempt')).json()).confirmation;
  await pay();await paid();
  const rows=await f.prisma.order.findUniqueOrThrow({where:{publicId:first.orderId}});assert.equal(rows.paymentStatus,'PAID');
  await f.app.get(CommerceNotificationWorker).deliverOne();assert.equal(await f.prisma.commerceNotification.count({where:{orderId:rows.id}}),1);
  await ap.goto(f.admin+'/payments',{waitUntil:'commit'});await ap.getByRole('link',{name:first.orderId,exact:true}).waitFor();
  await ap.getByRole('link',{name:first.orderId,exact:true}).click();await ap.getByText('pay_', {exact:false}).first().waitFor();
  await page.screenshot({path:path.join(evidence,'payment-confirmed.png'),fullPage:true});
  await loginCustomer();
 });
 await journey('J2 failed provider payment then safe successful retry on same order',async()=>{
  const c=await own();await open(c.order.orderId);outcome='failed';await pay();await page.getByText('FAILED',{exact:false}).waitFor();
  assert.equal((await summary(c.order.orderId)).paymentStatus,'UNPAID');outcome='captured';await pay();await paid();const s=await summary(c.order.orderId);assert.equal(s.attempts.length,2);assert.equal(s.paymentStatus,'PAID');
 });
 await journey('J3 browser closes after capture before callback, reopen recovers',async()=>{
  const c=await own();await open(c.order.orderId);omitCallback=true;await pay();await page.waitForFunction(()=>!document.querySelector('#test-checkout'));
  await page.close();page=await context.newPage();page.setDefaultTimeout(60000);page.on('pageerror',e=>errors.push(e.name));
  await page.goto(f.store+'/account/orders/'+c.order.orderId,{waitUntil:'commit'});await paid();assert.equal((await summary(c.order.orderId)).attempts.length,1);omitCallback=false;
 });
 // A new page is needed after the previous browser-close case; retain the context capability.
 await journey('J4 interrupted verification remains uncertain and manual provider refresh recovers',async()=>{
  const c=await own();omitCallback=false;outcome='captured';
  await page.goto(f.store+'/account/orders/'+c.order.orderId,{waitUntil:'commit'});await page.getByRole('button',{name:/Retry secure payment|Pay securely/}).waitFor();
  let dropped=false;await page.route('**/payments/verify',async route=>{if(!dropped){dropped=true;await route.abort('failed');}else await route.continue();});
  await pay();await page.getByRole('status').filter({hasText:'Payment result is uncertain'}).waitFor();assert.equal((await summary(c.order.orderId)).paymentStatus,'UNPAID');
  await page.unroute('**/payments/verify');await page.getByRole('button',{name:'Refresh payment status',exact:true}).click();await paid();
 });
 await journey('J5 partial refund review, provider pending then processed, visible to customer',async()=>{
  partial=await own();await open(partial.order.orderId);await pay();await paid();await refundUI(partial,'5000','Partial item return');
  let s=await summary(partial.order.orderId);assert.equal(s.reservedRefundPaise,500000);assert.equal(s.refundedPaise,0);
  for(const r of provider.refunds.values())if(r.id===s.refunds[0].providerRefundId)r.status='processed';
  await ap.getByRole('button',{name:'Refresh refund',exact:true}).click();await ap.getByText('PROCESSED',{exact:false}).waitFor();
  await page.reload();await page.getByRole('heading',{name:'Refund history',exact:true}).waitFor();assert.equal((await summary(partial.order.orderId)).refundedPaise,500000);
 });
 await journey('J6 full remaining refund, no new collection and commercial order preserved',async()=>{
  provider.refundState='processed';await refundUI(partial,'20000','Remaining full refund');provider.refundState='pending';
  const s=await summary(partial.order.orderId);assert.equal(s.refundStatus,'FULL');assert.equal(s.paymentStatus,'PAID');assert.equal(s.commercialStatus,'CONFIRMED');await page.reload();await page.getByRole('heading',{name:'Refund history',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:/secure payment|Pay securely/}).count(),0);
 });
 await journey('J7 refund limit, customer ownership and staff refund permissions enforced',async()=>{
  const c=await own();await open(c.order.orderId);await pay();await paid();const s=await summary(c.order.orderId);const paymentId=s.attempts[0].id;
  await good(f,`/admin/orders/${c.order.orderId}/payments/${paymentId}/refunds`,{pair:admin,method:'POST',data:{amountPaise:2000000,reason:'Return',idempotencyKey:randomUUID()}});
  assert.equal((await call(f,`/admin/orders/${c.order.orderId}/payments/${paymentId}/refunds`,{pair:admin,method:'POST',data:{amountPaise:600000,reason:'Excess',idempotencyKey:randomUUID()}})).status,409);
  const other=await register(f,'wave2-other');assert.equal((await call(f,`/customer/orders/${c.order.orderId}/payments`,{pair:other.pair})).status,404);
  const role=await f.prisma.role.findUniqueOrThrow({where:{code:'ADMIN'}});const permission=await f.prisma.permission.findUniqueOrThrow({where:{code:'payments.refund'}});
  await f.prisma.rolePermission.delete({where:{roleId_permissionId:{roleId:role.id,permissionId:permission.id}}});
  try{assert.equal((await call(f,`/admin/orders/${c.order.orderId}/payments/${paymentId}/refunds`,{pair:admin,method:'POST',data:{amountPaise:100,reason:'Denied',idempotencyKey:randomUUID()}})).status,403);}finally{await f.prisma.rolePermission.create({data:{roleId:role.id,permissionId:permission.id}});}
 });
 await journey('J8 full-payment-only API rejects advance, percentage, partial and balance inputs; partial captures cannot settle',async()=>{
  // Give the independent order its own payment rate-limit bucket.
  account=await register(f,'wave2-partial-capture');
  await loginCustomer();
  const c=await own();for(const data of [{amountPaise:500000},{advance:500000},{percentage:20},{partialPayment:500000},{balancePayment:true}])assert.equal((await call(f,`/customer/orders/${c.order.orderId}/payments/initiate`,{pair:account.pair,method:'POST',data:{idempotencyKey:randomUUID(),...data}})).status,400);
  const intent=await good(f,`/customer/orders/${c.order.orderId}/payments/initiate`,{pair:account.pair,method:'POST',data:{idempotencyKey:randomUUID()}});provider.add(intent.providerOrderId,'captured',500000);provider.add(intent.providerOrderId,'captured',2000000);
  await page.goto(f.store+'/account/orders/'+c.order.orderId,{waitUntil:'commit'});await page.getByRole('heading',{name:'Payment history',exact:true}).waitFor();await page.getByText('CAPTURED',{exact:false}).first().waitFor();assert.equal((await summary(c.order.orderId)).paymentStatus,'UNPAID');
 });
 await journey('J9 refund keeps independently cancelled commercial status and inventory',async()=>{
  const c=await own();await open(c.order.orderId);await pay();await paid();await f.prisma.order.update({where:{publicId:c.order.orderId},data:{status:'CANCELLED'}});provider.refundState='processed';await refundUI(c,'1000','Independent lifecycle');provider.refundState='pending';assert.equal((await summary(c.order.orderId)).commercialStatus,'CANCELLED');
 });
 await journey('J10 captured non-payable order preserved, reconciliation visible and audited review never resurrects',async()=>{
  const c=await own();const intent=await good(f,`/customer/orders/${c.order.orderId}/payments/initiate`,{pair:account.pair,method:'POST',data:{idempotencyKey:randomUUID()}});await f.prisma.order.update({where:{publicId:c.order.orderId},data:{status:'CANCELLED'}});provider.add(intent.providerOrderId);
  await page.goto(f.store+'/account/orders/'+c.order.orderId,{waitUntil:'commit'});await page.getByRole('heading',{name:'Payment history',exact:true}).waitFor();await page.getByText('CAPTURED',{exact:false}).first().waitFor();const s=await summary(c.order.orderId);assert.equal(s.capturedPaise,2500000);assert.equal(s.paymentStatus,'UNPAID');assert.equal(s.commercialStatus,'CANCELLED');
  await ap.goto(f.admin+'/payment-exceptions',{waitUntil:'commit'});await ap.getByText('CAPTURED_NON_PAYABLE_ORDER',{exact:false}).waitFor();await ap.getByLabel('Reconciliation review note',{exact:true}).fill('Captured funds reviewed, refund separately authorised');const reviewed=ap.waitForResponse(r=>r.request().method()==='POST'&&r.url().includes('/resolve'));await ap.locator('li').filter({has:ap.getByRole('link',{name:c.order.orderId,exact:true})}).getByRole('button',{name:'Acknowledge review',exact:true}).click();assert.equal((await reviewed).status(),201);assert.equal((await summary(c.order.orderId)).commercialStatus,'CANCELLED');assert.ok(await f.prisma.authAuditEvent.count({where:{eventType:'PAYMENT_EXCEPTION_REVIEWED'}}));
 });
 assert.deepEqual(errors,[]);
});
