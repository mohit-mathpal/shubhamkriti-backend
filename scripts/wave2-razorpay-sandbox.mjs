// Does not collect a payment. Creates/fetches a test provider order only when
// locally configured test credentials exist. Never prints credentials or signatures.
import { readFileSync, existsSync } from 'node:fs';
import { parse } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
const file=new URL('../.env',import.meta.url);
const local=existsSync(file)?parse(readFileSync(file)):{};
const settings=Object.fromEntries(['RAZORPAY_MODE','RAZORPAY_KEY_ID','RAZORPAY_KEY_SECRET'].map(k=>[k,process.env[k]??local[k]]));
if (!settings.RAZORPAY_KEY_ID || !settings.RAZORPAY_KEY_SECRET) console.log('BLOCKED: no configured Razorpay test credentials. No sandbox API requests made.');
else {
 const {RazorpayService,assertTestPaymentConfig}=await import('../dist/features/payments/razorpay.service.js');
 assertTestPaymentConfig(settings.RAZORPAY_MODE,settings.RAZORPAY_KEY_ID,settings.RAZORPAY_KEY_SECRET);
 const provider=new RazorpayService(new ConfigService(settings));
 const created=await provider.createOrder(100,randomUUID());
 const fetched=await provider.order(created.id);
 if(fetched.id!==created.id||fetched.amount!==100||fetched.currency!=='INR')throw Error('Sandbox order mismatch');
 console.log('PASS: real Razorpay test-mode order creation and fetch. No payment was collected. Capture and refund still require manual Checkout testing.');
}
