import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { InventoryService } from '../dist/features/inventory/inventory.service.js';
import { integrationEnvironment } from './infrastructure.mjs';

const visible = async locator => locator.waitFor({ state: 'visible', timeout: 30000 });
const textIs = async (locator, expected) => {
  const exact = new RegExp(`^${expected.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}$`);
  await visible(locator.filter({hasText:exact}));
  assert.equal(await locator.textContent(),expected);
};

test('real catalogue-to-customer journey on disposable PostgreSQL', { timeout: 1200000 }, async t => {
  const fixture = await integrationEnvironment({ useRuntimeRole: true, isolatedPorts: true });
  const {api, admin, store}=fixture;
  const evidence = process.env.BROWSER_EVIDENCE_DIR ?? path.resolve('../.tmp/milestone5a-final-acceptance/browser');
  await mkdir(evidence,{recursive:true});
  t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : { channel: 'chrome' }) });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  await context.tracing.start({ screenshots: true, snapshots: true });
  let page = await context.newPage();
  const customer = await context.newPage();
  const selectStoreVariant=async(id)=>{
    await customer.getByLabel('Choose a variant').selectOption(id);
  };
  const errors = [];
  const events=[];
  const observe = (name, target) => {
    for (const event of ['load','domcontentloaded']) target.on(event,()=>events.push({at:Date.now(),page:name,event,url:target.url()}));
    target.on('framenavigated',frame=>events.push({at:Date.now(),page:name,event:'navigation',url:frame.url()}));
    target.on('console',message=>events.push({at:Date.now(),page:name,event:'console',type:message.type(),text:message.text()}));
    target.on('response',response=>events.push({at:Date.now(),page:name,event:'response',url:response.url(),method:response.request().method(),status:response.status()}));
    target.on('requestfailed',request=>events.push({at:Date.now(),page:name,event:'requestfailed',url:request.url(),failure:request.failure()}));
    target.on("pageerror", error => errors.push(name + ": " + error.message));
  };
  observe("admin", page);
  observe("storefront", customer);
  const steps=[];
  let firstFailure;
  const step=async(name,callback)=>{
    if(firstFailure) return t.test(name,{skip:'Blocked by first failed precondition: '+firstFailure},()=>{});
    const passed=await t.test(name,async()=>{
      try {await callback();steps.push({name,status:'PASS'});}
      catch(error){firstFailure=name;steps.push({name,status:'FAIL',error:error.message});throw error;}
      finally {
        const products=await fixture.prisma.product.findMany({select:{id:true,slug:true,status:true,fulfilmentType:true,variants:{select:{id:true,sku:true,netMetalWeight:true,isActive:true,isDefault:true,pricing:true}},media:true,makingChargeRule:true}});
        await writeFile(path.join(evidence,'database-snapshots.jsonl'),JSON.stringify({step:name,products,orders:await fixture.prisma.order.count(),reservations:await fixture.prisma.inventoryReservation.count()})+'\n',{flag:'a'});
        if(!firstFailure && /real login|complete DRAFT|publish via|customer search|two real editors|persisted cart|archive via|ADMIN cannot/.test(name)) await page.screenshot({path:path.join(evidence,`${steps.length}-admin.png`),fullPage:true});
        await writeFile(path.join(evidence,'workflow.json'),JSON.stringify({database:fixture.database,api,admin,store,firstFailure,steps,acceptanceEvidence,transactions:fixture.transactions,pageErrors:errors},null,2));
        await writeFile(path.join(evidence,'navigation.json'),JSON.stringify(events,null,2));
        if(firstFailure){
          await writeFile(path.join(evidence,'failed.html'),await page.content().catch(()=>''));
          await writeFile(path.join(evidence,'failed-dom.json'),JSON.stringify({url:page.url(),body:await page.locator('body').innerText().catch(()=>''),loginMounted:await page.getByLabel('Email address').filter({visible:true}).count()},null,2));
          await page.screenshot({path:path.join(evidence,'failed.png'),fullPage:true,timeout:10000}).catch(()=>{});
          await writeFile(path.join(evidence,'failed-storefront.html'),await customer.content().catch(()=>''));
          await writeFile(path.join(evidence,'failed-storefront-dom.json'),JSON.stringify({url:customer.url(),body:await customer.locator('body').innerText().catch(()=>''),selectedVariant:await customer.getByLabel('Choose a variant').inputValue().catch(()=>null)},null,2));
          await customer.screenshot({path:path.join(evidence,'failed-storefront.png'),fullPage:true,timeout:10000}).catch(()=>{});
        }
      }
    });
    return passed;
  };
  t.after(async()=>{try {await context.tracing.stop({path:path.join(evidence,'browser-trace.zip')});} finally {await browser.close();}});
  page.on('dialog', dialog => dialog.accept());
  const request = async (route, method = 'GET', body) => page.evaluate(async ({ route, method, body }) => {
    const response = await fetch(route, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json().catch(() => null) };
  }, { route, method, body });
  let product;
  let categoryId;
  let guest;
  const acceptanceEvidence = [];
  const direct = async (route, method = 'GET', body, headers = {}) => {
    const response = await fetch(`${api}${route}`, { method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json().catch(() => null) };
  };
  const pickup = { fulfilmentMethod: 'SHOWROOM_PICKUP', contact: { recipientName: 'Acceptance customer', phone: '+919876543210', email: 'acceptance@example.test' } };
  const slug = 'browser-milestone-ring';
  await step('protected navigation redirects unauthenticated staff', async () => {
    await page.goto(`${admin}/products`, { waitUntil: 'commit', timeout: 120000 });
    await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor({ state: 'visible', timeout: 90000 });
    await page.getByLabel('Email address').filter({visible:true}).waitFor({ state: 'visible' });
    await page.waitForURL(/\/login$/, { waitUntil: 'commit' });
    assert.match(page.url(), /\/login/);
    assert.equal((await fetch(`${api}/admin/catalogue/products`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  });
  await step('real login, opaque HttpOnly session and protected shell', async () => {
    await page.getByLabel('Email address').filter({visible:true}).fill(fixture.user.email);
    await page.getByLabel('Password').filter({visible:true}).fill(fixture.password);
    const loginResponse=page.waitForResponse(response=>response.url()===`${admin}/api/auth/login` && response.request().method()==='POST',{timeout:90000});
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    assert.equal((await loginResponse).status(),200);
    await visible(page.getByRole('navigation', { name: 'Administration' }));
    const cookies = await context.cookies(admin);
    const session = cookies.find(cookie => cookie.name === 'sk_admin');
    assert.ok(session?.httpOnly);
    assert.equal(session.sameSite, 'Strict');
    assert.equal(await page.evaluate(() => Object.values(localStorage).some(value => /refreshToken|accessToken/.test(value))), false);
    assert.equal((await request('/api/auth/session')).status, 200);
  });
  await step('staff creates a category through the UI',async()=>{
    await page.goto(`${admin}/categories`,{waitUntil:'commit',timeout:120000});
    await page.getByLabel('Category name').fill('Acceptance browser category');
    await page.getByLabel('Category slug').fill('acceptance-browser-category');
    await page.getByRole('button',{name:'Create category',exact:true}).click();
    await visible(page.getByRole('status').filter({hasText:'Category created.'}));
    const row=await fixture.prisma.category.findUniqueOrThrow({where:{slug:'acceptance-browser-category'}});
    categoryId=row.id;acceptanceEvidence.push({check:'category created',id:row.id,slug:row.slug});
  });
  await step('staff creates a complete DRAFT product through the UI', async () => {
    const existing = await request('/api/backend/admin/catalogue/products', 'POST', {
      name: 'SKU conflict fixture', categoryId, description: '', metalCategory: 'SILVER', fulfilmentType: 'MADE_TO_ORDER',
      initialVariant: { sku: 'BROWSER-TAKEN', netMetalWeight: '1', weightUnit: 'GRAM', pricing: { pricingMode: 'FIXED', fixedSellingPrice: '100' } },
      makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '0' },
    });
    assert.equal(existing.status, 201);
    await page.goto(`${admin}/products/new`, { waitUntil: 'commit', timeout: 120000 });
    await visible(page.getByLabel('Product name'));
    await page.getByLabel('Product name').fill('Browser Milestone Ring');
    assert.equal(await page.locator('input[name="slug"]').count(), 0);
    await page.getByLabel('Description', { exact: false }).fill('Disposable browser integration product.');
    await page.getByLabel(/^Category\b/).selectOption(categoryId);
    await page.getByLabel('Metal category').selectOption('SILVER');
    await page.getByRole('checkbox', { name: 'Browser Pieces' }).check();
    await page.getByLabel('Fulfilment type').selectOption('READY_TO_SHIP');
    await page.getByLabel('SKU', { exact: false }).fill('BROWSER-TAKEN');
    await page.getByLabel('Net metal weight').fill('2.5');
    await page.getByLabel('Weight unit').selectOption('GRAM');
    await page.getByLabel('Fixed selling price (INR)').fill('1234.565');
    const conflict = page.waitForResponse(response => response.url().endsWith('/admin/catalogue/products') && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    assert.equal((await conflict).status(), 409);
    const sku = page.locator('input[name="sku"]');
    await page.locator('label').filter({ has: sku }).getByRole('alert').waitFor();
    assert.equal(await sku.getAttribute('aria-invalid'), 'true');
    assert.equal(await page.locator('label').filter({ has: sku }).getByRole('alert').textContent(), 'SKU BROWSER-TAKEN is already in use. Enter a different SKU.');
    await sku.fill('BROWSER-ONE');
    await page.getByLabel('Initial stock quantity').fill('0');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await page.waitForURL(/\/products\/[0-9a-f-]{36}$/, {waitUntil:'commit'});
    await visible(page.getByRole('heading', { name: 'Browser Milestone Ring', exact: true }).first());
    const id = page.url().split('/').at(-1);
    const result = await request(`/api/backend/admin/catalogue/products/${id}`);
    assert.equal(result.status, 200);
    product = result.data;
    assert.equal(product.slug, slug);
    assert.equal(product.status, 'DRAFT');
    assert.equal(product.variants.length, 1);
    assert.equal((await fixture.prisma.product.findUniqueOrThrow({ where: { id } })).status, 'DRAFT');
    acceptanceEvidence.push({check:'draft product persisted',id,categoryId,status:product.status,variantIds:product.variants.map(variant=>variant.id)});
  });
  await step('draft is excluded from public listing, detail and storefront', async () => {
    const listing = await fetch(`${api}/catalogue/products?search=${slug}`).then(response => response.json());
    assert.equal(listing.total, 0);
    assert.equal((await fetch(`${api}/catalogue/products/${slug}`)).status, 404);
    await customer.goto(`${store}/products/${slug}`, { waitUntil: 'commit', timeout: 120000 });
    // Next may already have streamed a 200 shell before notFound() resolves.
    // The public API must return 404 and the page must expose no product data.
    await visible(customer.getByRole('heading', { name: 'This piece is not available', exact: true }));
    assert.equal(await customer.getByTestId('product-price').count(), 0);
  });
  await step('default variant edit preserves its active/default invariants', async () => {
    const variant = page.locator('.variant-card').filter({ has: page.getByRole('heading', { name: 'BROWSER-ONE', exact: true }) });
    await variant.getByLabel('Net metal weight (BROWSER-ONE)').fill('2.75');
    const saved = page.waitForResponse(response => response.url().includes(`/variants/${product.variants[0].id}`) && response.request().method() === 'PATCH');
    await variant.getByRole('button', { name: 'Save variant', exact: true }).click();
    assert.equal((await saved).status(), 200);
    const result = await request(`/api/backend/admin/catalogue/products/${product.id}`);
    assert.equal(result.data.variants[0].isActive, true);
    assert.equal(result.data.variants[0].isDefault, true);
    assert.equal(result.data.variants[0].netMetalWeight, '2.75');
  });
  await step('pricing configuration and authoritative rounded preview', async () => {
    await page.getByRole('button', { name: 'Pricing & preview', exact: true }).first().click();
    const pricing = page.locator('.pricing-editor').first();
    await visible(pricing.getByLabel('Fixed selling price (INR)'));
    await pricing.getByLabel('Fixed selling price (INR)').fill('4321.125');
    await pricing.getByRole('button', { name: 'Save pricing', exact: true }).click();
    await visible(pricing.getByText('INR 4321.13', { exact: true }));
    const result = await request(`/api/backend/admin/pricing/products/${product.id}/variants/${product.variants[0].id}/preview`);
    assert.equal(result.data.unitPrice, '4321.13');
  });
  await step('variant creation through UI with a distinct backend price', async () => {
    await page.getByRole('button', { name: 'Add variant', exact: true }).click();
    const create = page.locator('.variant-create');
    await create.getByLabel('New variant SKU').fill('BROWSER-TWO');
    await create.getByLabel('New variant net metal weight').fill('3');
    await create.getByLabel('Fixed selling price (INR)').fill('2000');
    await create.getByRole('button', { name: 'Create variant', exact: true }).click();
    await visible(page.getByRole('heading', { name: 'BROWSER-TWO', exact: true }));
    product = (await request(`/api/backend/admin/catalogue/products/${product.id}`)).data;
    assert.equal(product.variants.length, 2);
  });
  await step('real image upload stores decodable bytes, with draft image privacy', async () => {
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#b6a078' } }).png().toBuffer();
    await writeFile(path.join(evidence,'uploaded-image.png'),png);
    await page.getByLabel(/^Product image\b/).setInputFiles({ name: 'test-product.png', mimeType: 'image/png', buffer: png });
    await page.getByLabel('Image alt text').fill('Disposable product image');
    const uploaded = page.waitForResponse(response => response.url().endsWith('/media/upload') && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Upload image', exact: true }).click();
    assert.equal((await uploaded).status(), 201);
    product = (await request(`/api/backend/admin/catalogue/products/${product.id}`)).data;
    assert.equal(product.media.length, 1);
    assert.equal((await fetch(`${api}${product.media[0].mediaUrl}`)).status, 404);
    const staffImage = await page.request.get(`${admin}/api/backend${product.media[0].mediaUrl}`);
    assert.equal(staffImage.status(), 200);
    const storedBytes=await staffImage.body();
    assert.equal((await sharp(storedBytes).metadata()).format, 'png');
    await writeFile(path.join(evidence,'retrieved-staff-image.png'),storedBytes);
    acceptanceEvidence.push({check:'real image bytes',mediaId:product.media[0].id,uploadedBytes:png.length,retrievedBytes:storedBytes.length,decodedFormat:'png',anonymousDraftStatus:404,staffStatus:200});
  });
  await step('invalid image rejected without metadata change', async () => {
    const response = await page.evaluate(async id => {
      const form = new FormData(); form.set('file', new Blob(['<script>alert(1)</script>'], { type: 'image/png' }), 'fake.png');
      form.set('altText', 'Invalid image'); form.set('displayOrder', '1'); form.set('isPrimary', 'false');
      return (await fetch(`/api/backend/admin/catalogue/products/${id}/media/upload`, { method: 'POST', body: form })).status;
    }, product.id);
    assert.equal(response, 415);
    assert.equal((await fixture.prisma.productMedia.count({ where: { productId: product.id } })), 1);
  });
  await step('publish via UI makes product discoverable with safe public fields', async () => {
    await page.getByRole('button', { name: 'Publish product', exact: true }).click();
    await visible(page.getByRole('status').filter({hasText:'Product published.'}));
    assert.equal((await fixture.prisma.product.findUniqueOrThrow({ where: { id: product.id } })).status, 'ACTIVE');
    const listing = await fetch(`${api}/catalogue/products?search=${slug}`).then(response => response.json());
    assert.equal(listing.total, 1);
    const publicProduct = listing.items[0];
    assert.equal(publicProduct.variants.find(variant => variant.isDefault).price.unitPrice, '4321.13');
    assert.equal(publicProduct.variants.find(variant => variant.isDefault).availability.status, 'OUT_OF_STOCK');
    for (const forbidden of ['breakdown', 'fixedSellingPrice', 'makingChargeRule', 'metalRateAmount', 'actorStaffId']) assert.equal(JSON.stringify(publicProduct).includes(`"${forbidden}"`), false);
    assert.equal((await fetch(`${api}${product.media[0].mediaUrl}`)).status, 200);
    const [identity, purchase] = await Promise.all(['identity', 'purchase'].map(async part => {
      const response = await fetch(`${api}/catalogue/products/${slug}/${part}`);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response.json();
    }));
    assert.equal(identity.id, purchase.id);
    assert.deepEqual(identity.media, publicProduct.media);
    assert.equal('variants' in identity, false);
    assert.deepEqual(purchase.variants, publicProduct.variants);
    assert.equal('media' in purchase, false);
    const derivative = await fetch(`${store}${product.media[0].mediaUrl}?w=32`, { headers: { accept: 'image/webp' } });
    assert.equal(derivative.status, 200);
    assert.equal(derivative.headers.get('content-type'), 'image/webp');
    assert.match(derivative.headers.get('cache-control'), /no-store/);
  });
  await step('customer search, detail, variant selection and price correctness', async () => {
    await customer.goto(`${store}/products`, { waitUntil: 'commit', timeout: 120000 });
    await customer.getByRole('searchbox', { name: 'Search jewellery' }).fill('Browser Milestone');
    await customer.getByRole('button', { name: 'Submit jewellery search' }).click();
    await visible(customer.getByRole('link', { name: 'Remove search for Browser Milestone' }));
    await customer.getByRole('button', { name: 'Filters', exact: true }).click();
    await customer.getByRole('dialog', { name: 'Filter jewellery' }).getByLabel('Category', { exact: true }).selectOption(categoryId);
    await customer.getByRole('button', { name: 'Apply filters', exact: true }).click();
    await visible(customer.getByRole('link', { name: 'Remove Category filter: Acceptance browser category' }));
    await customer.getByRole('heading', { name: 'Browser Milestone Ring', exact: true }).getByRole('link').click();
    await visible(customer.getByTestId('product-price'));
    await textIs(customer.getByTestId('product-price'),'₹4,321.13');
    assert.match(await customer.getByTestId('product-availability').textContent(), /out of stock/i);
    const second = product.variants.find(variant => variant.sku === 'BROWSER-TWO');
    await selectStoreVariant(second.id);
    await textIs(customer.getByTestId('product-price'),'₹2,000.00');
    assert.equal(await customer.getByLabel('Choose a variant').inputValue(),second.id);
    await visible(customer.locator('.specifications').getByText('BROWSER-TWO',{exact:true}));
    const images = await customer.locator('main img').evaluateAll(async nodes => {
      await Promise.all(nodes.map(node => node.decode()));
      return nodes.map(node => ({ complete: node.complete, width: node.naturalWidth }));
    });
    assert.ok(images.length > 0 && images.every(image => image.complete && image.width > 0));
    await customer.screenshot({path:path.join(evidence,'storefront-published.png'),fullPage:true});
    acceptanceEvidence.push({check:'published storefront',productId:product.id,defaultPrice:'4321.13',selectedPrice:'2000.00',availability:'out of stock',decodedImages:images});
  });
  await step('missing-rate variant displays confirmation, never a zero price', async () => {
    const result = await request(`/api/backend/admin/catalogue/products/${product.id}/variants`, 'POST', { sku: 'BROWSER-DYNAMIC', netMetalWeight: '2', weightUnit: 'GRAM', pricing: { pricingMode: 'DYNAMIC' } });
    assert.equal(result.status, 201);
    await customer.reload({ waitUntil: 'commit' });
    await selectStoreVariant(result.data.id);
    await textIs(customer.getByTestId('product-price'),'Price confirmation required');
    const detail = await fetch(`${api}/catalogue/products/${slug}`).then(response => response.json());
    const dynamic = detail.variants.find(variant => variant.id === result.data.id);
    assert.equal(dynamic.price.unitPrice, null);
    assert.equal(dynamic.price.status, 'INSPECTION_REQUIRED');
    assert.equal('reason' in dynamic.price, false);
  });
  await step('mobile detail fits viewport and keyboard variant selection works', async () => {
    await customer.setViewportSize({ width: 390, height: 844 });
    await customer.getByLabel('Choose a variant').focus();
    await customer.keyboard.press('Home');
    await customer.keyboard.press('Enter');
    assert.equal(await customer.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await customer.screenshot({ path: path.join(evidence, 'mobile.png'), fullPage: true });
  });
  await step('metal-rate UI persists effective rates and storefront recalculates dynamic prices', async () => {
    const rates = await context.newPage();
    await rates.goto(`${admin}/metal-rates`, { waitUntil: 'commit', timeout: 120000 });
    const form = rates.locator('form').filter({ has: rates.getByRole('button', { name: 'Record metal rate', exact: true }) });
    for (const [amount, effectiveAt, expected] of [['100', '2020-01-01T00:00:00Z', '200.00'], ['120', '2021-01-01T00:00:00Z', '240.00']]) {
      await form.getByLabel(/^Metal category\b/).selectOption('SILVER');
      await form.getByLabel('Rate amount (INR)').fill(amount);
      await form.getByLabel(/^Basis weight\b/).fill('1');
      await form.getByLabel(/^Basis unit\b/).selectOption('GRAM');
      await form.getByLabel('Effective timestamp (with timezone)').fill(effectiveAt);
      const saved = rates.waitForResponse(r => r.url().endsWith('/admin/metal-rates') && r.request().method() === 'POST');
      await form.getByRole('button', { name: 'Record metal rate', exact: true }).click();
      const response=await saved;
      assert.equal(response.status(), 201);
      const createdRate=await response.json();
      // The existing service scopes DateTime parameters/results to UTC. Match
      // that mechanism for this independent read; the cluster default is IST.
      const row=await fixture.prisma.$transaction(async tx=>{
        await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
        return tx.metalRate.findUniqueOrThrow({where:{id:createdRate.id}});
      });
      assert.equal(row.metalCategory,'SILVER');
      assert.equal(row.effectiveAt.toISOString(),new Date(effectiveAt).toISOString());
      assert.equal(row.rateAmount.toString(), amount);
      const detail = (await direct(`/catalogue/products/${slug}`)).data;
      assert.equal(detail.variants.find(v => v.sku === 'BROWSER-DYNAMIC').price.unitPrice, expected);
      await customer.reload({ waitUntil: 'commit' });
      await selectStoreVariant(detail.variants.find(v => v.sku === 'BROWSER-DYNAMIC').id);
      await visible(customer.getByText(`₹${Number(expected).toFixed(2)}`, { exact: true }));
      acceptanceEvidence.push({ check: 'effective metal rate', id:createdRate.id, rateAmount: amount, effectiveAt:row.effectiveAt.toISOString(), dynamicPrice: expected });
    }
    await rates.close();
  });
  await step('two real editors refresh shared prices; an independent stale tab receives 409 and recovers', async () => {
    await page.reload({ waitUntil: 'commit' });
    const editors = [];
    for (const sku of ['BROWSER-ONE', 'BROWSER-TWO']) {
      const card = page.locator('.variant-card').filter({ has: page.getByRole('heading', { name: sku, exact: true }) });
      await card.getByRole('button', { name: 'Pricing & preview', exact: true }).click();
      const editor = card.locator('.pricing-editor');
      await editor.getByLabel(/^Pricing mode\b/).selectOption('DYNAMIC');
      const saved = page.waitForResponse(r => /\/variants\/[^/]+$/.test(new URL(r.url()).pathname) && r.request().method() === 'PUT');
      await editor.getByRole('button', { name: 'Save pricing', exact: true }).click();
      assert.equal((await saved).status(), 200);
      await visible(page.getByRole('status').filter({hasText:'Pricing saved and preview refreshed.'}));
      await visible(editor.getByText(sku==='BROWSER-ONE'?'INR 330.00':'INR 360.00',{exact:true}));
      editors.push(editor);
    }
    const staleContext = await browser.newContext();
    const stale = await staleContext.newPage();
    await stale.goto(`${admin}/login`, {waitUntil:'commit',timeout:120000});
    await stale.getByLabel('Email address').filter({visible:true}).fill(fixture.user.email);
    await stale.getByLabel('Password').filter({visible:true}).fill(fixture.password);
    await stale.getByRole('button', {name:'Sign in',exact:true}).click();
    await visible(stale.getByRole('navigation',{name:'Administration'}));
    assert.equal(await fixture.prisma.authSession.count({where:{adminUserId:fixture.user.id,revokedAt:null}}),2);
    await stale.goto(`${admin}/products/${product.id}`, { waitUntil: 'commit', timeout: 120000 });
    const staleCard = stale.locator('.variant-card').filter({ has: stale.getByRole('heading', { name: 'BROWSER-TWO', exact: true }) });
    await staleCard.getByRole('button', { name: 'Pricing & preview', exact: true }).click();
    const staleEditor = staleCard.locator('.pricing-editor');
    await visible(staleEditor.getByLabel('Making-charge value (all product variants)'));
    await editors[0].getByLabel('Making-charge method (all product variants)').selectOption('FIXED_PER_PIECE');
    await editors[0].getByLabel('Making-charge value (all product variants)').fill('50.123456');
    const saved = page.waitForResponse(r => r.url().endsWith('/making-charges') && r.request().method() === 'PUT');
    await editors[0].getByRole('button', { name: 'Save product making charges', exact: true }).click();
    assert.equal((await saved).status(), 200);
    await visible(editors[1].locator('input[name="chargeValue"][value="50.123456"]'));
    await visible(editors[0].getByText('INR 380.12', { exact: true }));
    await visible(editors[1].getByText('INR 410.12', { exact: true }));
    await staleEditor.getByLabel('Making-charge value (all product variants)').fill('1');
    const conflict = stale.waitForResponse(r => r.url().endsWith('/making-charges') && r.request().method() === 'PUT');
    await staleEditor.getByRole('button', { name: 'Save product making charges', exact: true }).click();
    const response = await conflict;
    assert.equal(response.status(), 409);
    assert.equal((await response.json()).code, 'MAKING_CHARGE_CONFLICT');
    await visible(staleEditor.getByText(/Product making charges changed/));
    await visible(staleEditor.locator('input[name="chargeValue"][value="50.123456"]'));
    const rule = await fixture.prisma.productMakingChargeRule.findUniqueOrThrow({ where: { productId: product.id } });
    assert.equal(rule.chargeValue.toString(), '50.123456');
    const siblingId=product.variants.find(variant=>variant.sku==='BROWSER-TWO').id;
    const siblingConfigRoute=`/api/backend/admin/pricing/products/${product.id}/variants/${siblingId}`;
    const sharedVersion=(await request(siblingConfigRoute)).data.makingChargeVersion;
    await editors[1].getByLabel(/^Pricing mode\b/).selectOption('FIXED');
    await editors[1].getByLabel('Fixed selling price (INR)').fill('77.1234');
    const variantSaved = page.waitForResponse(r => /\/variants\/[^/]+$/.test(new URL(r.url()).pathname) && r.request().method() === 'PUT');
    await editors[1].getByRole('button', { name: 'Save pricing', exact: true }).click();
    assert.equal((await variantSaved).status(), 200);
    assert.equal((await fixture.prisma.productMakingChargeRule.findUniqueOrThrow({ where: { productId: product.id } })).chargeValue.toString(), '50.123456');
    assert.equal((await request(siblingConfigRoute)).data.makingChargeVersion,sharedVersion);
    const variantDetail=await direct(`/catalogue/products/${slug}`);
    assert.equal(variantDetail.data.variants.find(variant=>variant.sku==='BROWSER-TWO').price.unitPrice,'77.12');
    await customer.reload({ waitUntil: 'commit' });
    await selectStoreVariant(product.variants[0].id);
    await visible(customer.getByText('₹380.12', { exact: true }));
    acceptanceEvidence.push({ check: 'shared pricing conflict', firstStatus: 200, staleStatus: 409, conflictCode: 'MAKING_CHARGE_CONFLICT', finalSharedValue: rule.chargeValue.toString(), firstVariantPrice: '380.12', siblingDynamicPrice: '410.12', variantOnlyPrice: '77.12' });
    assert.equal(await stale.evaluate(async()=> (await fetch('/api/auth/logout',{method:'POST'})).status),200);
    await staleContext.close();
    await page.screenshot({ path: path.join(evidence,'shared-pricing-postgres.png'), fullPage: true });
  });
  await step('live pricing permission removal is enforced by backend', async () => {
    const role = await fixture.prisma.role.findUniqueOrThrow({ where: { code: 'ADMIN' } });
    const permission = await fixture.prisma.permission.findUniqueOrThrow({ where: { code: 'pricing.update' } });
    await fixture.prisma.rolePermission.delete({ where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } } });
    const result = await request(`/api/backend/admin/pricing/products/${product.id}/variants/${product.variants[0].id}`, 'PUT', { pricingMode: 'FIXED', fixedSellingPrice: '1' });
    assert.equal(result.status, 403);
    assert.equal((await request('/api/backend/admin/catalogue/products', 'POST', {})).status, 403);
    await fixture.prisma.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
  });
  await step('persisted cart withdraws DRAFT details and checkout rejects without creating an order', async () => {
    await new InventoryService(fixture.prisma).stockIn(product.variants[0].id, 1);
    const created = await direct('/carts/guest', 'POST');
    assert.equal(created.status, 201);
    guest = created.data;
    const headers = { 'x-cart-token': guest.guestToken };
    const added = await direct('/cart/items', 'POST', { variantId: product.variants[0].id, quantity: 1 }, headers);
    assert.equal(added.status, 200);
    assert.equal(added.data.items[0].pricing.unitPrice, '380.12');
    const publishedPreview = await direct('/checkout/preview', 'POST', pickup, headers);
    assert.equal(publishedPreview.status, 200);
    assert.equal(publishedPreview.data.canConfirm, true);
    const transactionStart = fixture.transactions.length;
    await page.reload({ waitUntil: 'commit' });
    await page.getByRole('button', { name: 'Return to draft', exact: true }).click();
    await visible(page.getByRole('button', { name: 'Publish product', exact: true }));
    assert.equal((await fixture.prisma.product.findUniqueOrThrow({ where: { id: product.id } })).status, 'DRAFT');
    const cart = await direct('/cart', 'GET', undefined, headers);
    assert.equal(cart.status, 200);
    assert.equal(cart.data.items.length, 1);
    const line = cart.data.items[0];
    assert.equal(line.product, null);assert.equal(line.variant, null);assert.equal(line.fulfilmentType, null);assert.equal(line.lineTotal, null);
    assert.deepEqual(line.pricing, { status: 'UNAVAILABLE', currency: 'INR', unitPrice: null });
    assert.equal(line.quantity, 1);
    const preview = await direct('/checkout/preview', 'POST', pickup, headers);
    assert.equal(preview.status, 200);assert.equal(preview.data.canConfirm, false);assert.equal(preview.data.items[0].product, null);assert.equal(preview.data.items[0].pricing.unitPrice, null);
    const ordersBefore = await fixture.prisma.order.count();
    const reservationsBefore=await fixture.prisma.inventoryReservation.count();
    const confirmed = await direct('/checkout/confirm', 'POST', { ...pickup, priceAcknowledgementToken: publishedPreview.data.priceAcknowledgement.token }, { ...headers, 'idempotency-key': randomUUID() });
    assert.equal(confirmed.status, 409);assert.equal(confirmed.data.code, 'PRODUCT_UNAVAILABLE');
    assert.equal(await fixture.prisma.order.count(), ordersBefore);
    assert.equal(await fixture.prisma.inventoryReservation.count(), reservationsBefore);
    assert.equal(await fixture.prisma.cartItem.count({ where: { variantId: product.variants[0].id } }), 1);
    for (const value of ['breakdown', 'reason', '380.12', 'BROWSER-ONE', 'Browser Milestone Ring']) { assert.equal(JSON.stringify(cart.data).includes(value), false);assert.equal(JSON.stringify(preview.data).includes(value), false); }
    assert.equal((await direct(product.media[0].mediaUrl)).status, 404);
    for (const part of ['identity', 'purchase']) {
      assert.equal((await direct(`/catalogue/products/${slug}/${part}`)).status, 404);
    }
    assert.equal((await fetch(`${store}${product.media[0].mediaUrl}?w=32`, { headers: { accept: 'image/webp' } })).status, 404);
    assert.equal((await direct(`/catalogue/products/${slug}`)).status,404);
    const transactionQueries = fixture.transactions.slice(transactionStart);
    assert.ok(transactionQueries.filter(q => /SET TRANSACTION ISOLATION LEVEL REPEATABLE READ/i.test(q.query) && q.status==='completed').length >= 3);
    assert.ok(transactionQueries.some(q => /^ROLLBACK/i.test(q.query)));
    acceptanceEvidence.push({ check: 'draft cart/checkout withdrawal', cart: cart.data, preview: { canConfirm: preview.data.canConfirm, items: preview.data.items }, confirmation: { status: confirmed.status, code: confirmed.data.code }, ordersBefore, ordersAfter: await fixture.prisma.order.count(), reservationsBefore, reservationsAfter: await fixture.prisma.inventoryReservation.count(), transactionQueries });
  });
  await step('archive via UI removes public listing and detail', async () => {
    await page.reload({ waitUntil: 'commit' });
    await page.getByRole('button', { name: 'Archive product', exact: true }).click();
    await visible(page.getByRole('status').filter({hasText:'Product archived.'}));
    assert.equal((await fetch(`${api}/catalogue/products/${slug}`)).status, 404);
    const listing = await fetch(`${api}/catalogue/products?search=${slug}`).then(response => response.json());
    assert.equal(listing.total, 0);
    assert.equal((await fixture.prisma.product.findUniqueOrThrow({ where: { id: product.id } })).status, 'ARCHIVED');
    assert.equal((await direct(product.media[0].mediaUrl)).status, 404);
    const cart = await direct('/cart', 'GET', undefined, { 'x-cart-token': guest.guestToken });
    assert.equal(cart.data.items.length, 1);assert.equal(cart.data.items[0].product, null);assert.equal(cart.data.items[0].pricing.unitPrice, null);
    await customer.goto(`${store}/products/${slug}`,{waitUntil:'commit',timeout:120000});
    await visible(customer.getByRole('heading',{name:'This piece is not available',exact:true}));
    assert.equal(await customer.getByTestId('product-price').count(),0);
    acceptanceEvidence.push({ check: 'archive withdrawal', databaseStatus: 'ARCHIVED', listingTotal: listing.total, publicDetailStatus: 404, mediaStatus: 404, cartItemPreserved: true });
  });
  await step('ADMIN cannot perform SUPER_ADMIN-only staff management and no staff record is written', async () => {
    const logout = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/auth/logout' && response.request().method() === 'POST');
    await page.getByRole('button',{name:'Sign out',exact:true}).click();
    assert.equal((await logout).status(), 200);
    // The old tab can still reload in response to the session-change broadcast.
    await page.close();
    page = await context.newPage();
    observe('admin', page);
    await page.goto(admin + '/login', { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Email address').filter({visible:true}).fill(fixture.user.email);
    await page.getByLabel('Password').filter({visible:true}).fill(fixture.password);
    await page.getByRole('button',{name:'Sign in',exact:true}).click();
    await visible(page.getByRole('navigation',{name:'Administration'}));
    const session=await request('/api/auth/session');
    assert.equal(session.status,200);
    assert.deepEqual(session.data.roles.map(role=>role.code),['ADMIN']);
    const count = await fixture.prisma.adminUser.count();
    const result = await request('/api/backend/admin/users', 'POST', { email: 'denied-staff@acceptance.test', name: 'Must not exist', password: 'Disposable-Test!123', roleCodes: ['ADMIN'] });
    assert.equal(result.status, 403);assert.equal(await fixture.prisma.adminUser.count(), count);
    acceptanceEvidence.push({ check: 'ADMIN staff-management denial', status: result.status, staffCountBefore: count, staffCountAfter: await fixture.prisma.adminUser.count() });
  });
  await step('logout revokes the backend session', async () => {
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await visible(page.getByRole('button', { name: 'Sign in', exact: true }));
    assert.equal((await request('/api/auth/session')).status, 401);
    assert.deepEqual(errors, []);
    assert.equal(await fixture.prisma.authSession.count({ where: { adminUserId: fixture.user.id, revokedAt: null } }), 0);
  });

  await customer.screenshot({ path: path.join(evidence, 'storefront-mobile.png'), fullPage: true });
  await writeFile(path.join(evidence, 'browser-runtime.json'), JSON.stringify({ node: process.version, database: 'disposable PostgreSQL 18', pageErrors: errors, scope: 'real browser and HTTP APIs; no mocked catalogue or auth' }, null, 2));
  await writeFile(path.join(evidence, 'postgres-acceptance-browser.json'), JSON.stringify({ runtimeRole: 'acceptance_runtime', acceptanceEvidence, transactions: fixture.transactions }, null, 2));
});
