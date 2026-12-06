// Real provider test only. Never imports a mock provider or live credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile,writeFile,mkdir } from 'node:fs/promises';
import { parse } from 'dotenv';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { integrationEnvironment } from './infrastructure.mjs';
import { RazorpayService,assertTestPaymentConfig } from '../dist/features/payments/razorpay.service.js';
import { good,guestOrder,staff } from './wave1-support.mjs';

test('Real Razorpay test Checkout, server verification and partial/full refund APIs', { timeout:600000 }, async t=>{
 const local=parse(await readFile(new URL('../.env',import.meta.url)));
 const settings=Object.fromEntries(['RAZORPAY_MODE','RAZORPAY_KEY_ID','RAZORPAY_KEY_SECRET'].map(k=>[k,process.env[k]??local[k]]));
 assertTestPaymentConfig(settings.RAZORPAY_MODE,settings.RAZORPAY_KEY_ID,settings.RAZORPAY_KEY_SECRET);
 const provider=new RazorpayService(new ConfigService(settings));
 let html='';let browser;const f=await integrationEnvironment({isolatedPorts:true,applications:[],paymentProvider:provider,configureApp(app){app.use('/wave2-sandbox-checkout',(_req,res)=>res.type('html').send(html));}});f.renewTokens=true;
 t.after(async()=>{await browser?.close();await f.close();});
 const admin=await staff(f);
 const p=await good(f,'/admin/catalogue/products',{pair:admin,method:'POST',data:{categoryId:f.category.id,name:'Sandbox Paid Ring',slug:'sandbox-paid-ring',description:'Disposable paid commerce fixture',metalCategory:'SILVER',fulfilmentType:'MADE_TO_ORDER',status:'ACTIVE',initialVariant:{sku:'SANDBOX-RING',netMetalWeight:'2',weightUnit:'GRAM',pricing:{pricingMode:'FIXED',fixedSellingPrice:'10'}},makingChargeRule:{method:'FIXED_PER_PIECE',chargeValue:'0'}}});
 const c=await guestOrder(f,p,'sandbox@example.test',false);const headers={'x-cart-token':c.token};
 const base=`/orders/${c.order.orderId}/payments`;
 const intent=await good(f,base+'/initiate',{method:'POST',headers,data:{idempotencyKey:randomUUID()}});
 assert.ok(intent.keyId.startsWith('rzp_test_'));assert.equal(intent.amountPaise,2000);
 // This isolated fixture page exercises the actual provider Checkout and Backend;
 // the separate ten-journey suite covers the real Storefront and Admin components.
 html=`<!doctype html><html><head><title>Razorpay test only</title><script src="https://checkout.razorpay.com/v1/checkout.js"></script></head><body><h1>Razorpay TEST MODE</h1><button id="pay">Complete test payment</button><p id="state"></p><script>
 document.getElementById('pay').onclick=()=>new Razorpay({key:${JSON.stringify(intent.keyId)},order_id:${JSON.stringify(intent.providerOrderId)},amount:${intent.amountPaise},currency:'INR',name:'Shubhamkriti test',description:'Test payment only',prefill:{name:'Sandbox Customer',email:'sandbox@example.test'},config:{display:{blocks:{banks:{name:'Netbanking test',instruments:[{method:'netbanking'}]}},sequence:['block.banks'],preferences:{show_default_blocks:false}}},handler:async response=>{const result=await fetch('/api/v1${base}/verify',{method:'POST',headers:{'content-type':'application/json','X-Cart-Token':${JSON.stringify(c.token)}},body:JSON.stringify({attemptId:${JSON.stringify(intent.attemptId)},...response})});const data=await result.json();document.getElementById('state').textContent=result.ok?data.paymentStatus:'VERIFICATION_PENDING';}}).open();
 </script></body></html>`;
 browser=await chromium.launch({channel:'chrome',headless:true});const page=await browser.newPage();page.setDefaultTimeout(60000);
 const evidence=new URL('../.tmp/wave2-real-sandbox/',import.meta.url);await mkdir(evidence,{recursive:true});
 try{
  await page.goto((await f.app.getUrl())+'/wave2-sandbox-checkout',{waitUntil:'domcontentloaded'});await page.getByRole('button',{name:'Complete test payment',exact:true}).click();
  const frame=page.frameLocator('iframe.razorpay-checkout-frame');
  const phone=frame.getByPlaceholder('Mobile number',{exact:true});
  await phone.waitFor({state:'visible',timeout:15000});
  await phone.fill('9000090000'); await frame.getByRole('button',{name:'Continue',exact:true}).click();
  await frame.getByTestId('contact-overlay-container').waitFor({state:'hidden',timeout:20000});
  await frame.getByText('Netbanking',{exact:true}).first().click();
  // Razorpay's official test guide permits any listed bank and a mock Success action.
  const popupPromise=page.waitForEvent('popup',{timeout:30000}).catch(()=>null);
  const bank=frame.getByText('Bank of Baroda - Retail Banking',{exact:true}).first();await bank.click();
  const pay=frame.getByRole('button',{name:/Pay|Continue|Proceed/i}).last();if(await pay.isVisible())await pay.click();
  const popup=await popupPromise;
  if(popup)await popup.getByText('Success',{exact:true}).click();
  else {const success=frame.getByRole('button',{name:/Success/i});if(await success.count())await success.click();else await page.getByRole('button',{name:/Success/i}).click();}
  await page.locator('#state').filter({hasText:'PAID'}).waitFor();
  const paid=await good(f,base,{headers});assert.equal(paid.paymentStatus,'PAID');assert.equal(paid.capturedPaise,2000);
  const paymentId=paid.attempts.find(p=>p.capturedAt).id;
  const partial=await good(f,`/admin/orders/${c.order.orderId}/payments/${paymentId}/refunds`,{pair:admin,method:'POST',data:{amountPaise:500,reason:'Sandbox partial refund',idempotencyKey:randomUUID()}});
  const partialRefresh=await good(f,`/admin/refunds/${partial.id}/refresh`,{pair:admin,method:'POST',data:{}});
  assert.ok(['PENDING','PROCESSED'].includes(partialRefresh.status));
  const full=await good(f,`/admin/orders/${c.order.orderId}/payments/${paymentId}/refunds`,{pair:admin,method:'POST',data:{amountPaise:1500,reason:'Sandbox full remaining refund',idempotencyKey:randomUUID()}});
  await good(f,`/admin/refunds/${full.id}/refresh`,{pair:admin,method:'POST',data:{}});
  const result=await good(f,base,{headers});assert.equal(result.paymentStatus,'PAID');assert.equal(result.commercialStatus,'CONFIRMED');assert.equal(result.refundedPaise,2000);assert.equal(result.refundStatus,'FULL');
  await writeFile(new URL('results.json',evidence),JSON.stringify({provider:'REAL RAZORPAY TEST MODE',checkout:'PASS',signatureAndCapture:'PASS',partialRefundStatus:partialRefresh.status,fullRefundStatus:full.status,refundedPaise:result.refundedPaise,reservedRefundPaise:result.reservedRefundPaise,noRealMoney:true},null,2));
 }catch(error){
  // Screenshots contain only disposable fixture identities and test-mode Checkout.
  await page.screenshot({path:new URL('checkout-failure.png',evidence).pathname.replace(/^\/([A-Za-z]:)/,'$1'),fullPage:true}).catch(()=>{});
  const texts=await Promise.all(page.frames().map(async frame=>({name:frame.name(),text:(await frame.locator('body').innerText().catch(()=>'' )).slice(0,8000)})));
  await writeFile(new URL('checkout-diagnostic.json',evidence),JSON.stringify(texts,null,2));throw error;
 }
});
