import type { BrowserWorker } from "@cloudflare/puppeteer";
import { openBrowser } from "../../../../foundation/visual-qa/browser-probe.ts";
import type { BusinessMapDocument } from "../publication/contract.ts";

export const guideFrame = (doc: BusinessMapDocument) => `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html{color-scheme:light dark}body{margin:0;padding:12px 18px 32px;font:1rem system-ui}${doc.css}</style><body>${doc.html}</body></html>`;

// Also run against the first operator-authored release using a local Chromium browser.
export const measureGuide = `(async () => {
  const bad=[];
  const root=document.querySelector('.business-guide');
  if(!root || !root.querySelector('h1') || !root.querySelector('section[id]'))throw Error('Missing business content');
  for(const group of root.querySelectorAll('.options')){
    for(const input of group.querySelectorAll('input')){
      const label=input.nextElementSibling; label.click();
      if(!input.checked || label.nextElementSibling.getBoundingClientRect().height===0)bad.push('comparison did not switch');
    }
  }
  for(const item of root.querySelectorAll('details')){
    const start=item.open; item.querySelector('summary').click();
    if(item.open===start)bad.push('process step did not switch');
    item.open=true;
  }
  for(const anchor of root.querySelectorAll('section[id]')){
    anchor.scrollIntoView(); if(!anchor.getBoundingClientRect().height)bad.push('empty anchor '+anchor.id);
  }
  for(const meter of root.querySelectorAll('meter'))if(!(meter.max>0) || meter.value>meter.max)bad.push('invalid chart scale');
  if(document.documentElement.scrollWidth>window.innerWidth+1)bad.push('horizontal overflow');
  window.scrollTo(0,document.documentElement.scrollHeight);
  if(root.lastElementChild.getBoundingClientRect().bottom>window.innerHeight+2)bad.push('cannot reach sources');
  if(bad.length)throw Error(bad.join('; '));
  return {height:document.documentElement.scrollHeight,sections:root.querySelectorAll('section[id]').length,links:root.querySelectorAll('a').length};
})()`;

export async function inspectGuides(binding:BrowserWorker,documents:readonly BusinessMapDocument[]){
  const browser=await openBrowser(binding);
  const page=await browser.newPage();
  page.setDefaultTimeout(30_000);
  try{
    for(const doc of documents) for(const dark of [false,true]){
      await page.setViewport({width:dark?375:402,height:812});
      await page.emulateMediaFeatures([{name:"prefers-color-scheme",value:dark?"dark":"light"}]);
      await page.setContent(guideFrame(doc),{timeout:30_000});
      if(dark) await page.addStyleTag({content:"html{font-size:22px}"});
      await page.evaluate(measureGuide);
    }
  }finally{
    await page.close().catch(()=>undefined);
    browser.disconnect();
  }
}

export function inspectGuide(binding: BrowserWorker, doc: BusinessMapDocument) {
  return inspectGuides(binding, [doc]);
}
