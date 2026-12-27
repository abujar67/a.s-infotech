import assert from "node:assert/strict";
import fs from "node:fs";
import {reportedMobileModel,failedLoginDetails,reportedBrowser,reportedLoginIP,loginDeviceDetails} from "../supabase/functions/app-api/login-model.mjs";
const headers=x=>({get:k=>x[k]??null});
const android="Mozilla/5.0 (Linux; Android 13; SM-A146B Build/TP1A.220624.014; wv) AppleWebKit/537.36";
assert.equal(reportedMobileModel(headers({"user-agent":android})),"SM-A146B");
assert.equal(reportedMobileModel(headers({"user-agent":"Mozilla/5.0 (Linux; U; Android 4.4.2; en-US; GT-I9500 Build/KOT49H)"})),"GT-I9500");
assert.equal(reportedMobileModel(headers({"user-agent":"Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36","sec-ch-ua-mobile":"?1"})),"");
assert.equal(reportedMobileModel(headers({"user-agent":"Mozilla/5.0 (Linux; Android 10; K)","sec-ch-ua-model":'"Pixel 8 Pro"'})),"Pixel 8 Pro");
assert.equal(reportedMobileModel(headers({"user-agent":"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)"})),"");
assert.equal(reportedMobileModel(headers({"user-agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64)","sec-ch-ua-model":'"PC MODEL"'})),"");
assert.equal(reportedMobileModel(headers({"user-agent":"Mozilla/5.0 (Linux; Android 13; K)","sec-ch-ua-model":'"<script>alert(1)</script>"'})),"");
assert.deepEqual(failedLoginDetails(headers({"user-agent":android,"x-forwarded-for":"192.0.2.1","authorization":"fixture"})),{reason:"Invalid PIN",mobileModel:"SM-A146B",ipAddress:"192.0.2.1"});
assert.deepEqual(failedLoginDetails(headers({})),{reason:"Invalid PIN"});
const source=fs.readFileSync("supabase/functions/app-api/index.ts","utf8");
assert.equal((source.match(/action:"LOGIN_FAILED",details_json:failedLoginDetails\(req.headers\)/g)||[]).length,2);
assert.ok(source.includes('mobileModel:String(details.mobileModel||""),browser:String(details.browser||""),ipAddress:String(details.ipAddress||"")'));assert.ok(source.includes("...loginDeviceDetails(req.headers)"));

const hidden=headers({"user-agent":"Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36","cf-connecting-ip":"203.0.113.11","x-forwarded-for":"192.0.2.1"});
assert.deepEqual(loginDeviceDetails(hidden),{browser:"Chrome 143.0.0.0",ipAddress:"203.0.113.11"});
assert.deepEqual(loginDeviceDetails(headers({"user-agent":android,"x-forwarded-for":"192.0.2.1, 203.0.113.1"})),{mobileModel:"SM-A146B",ipAddress:"192.0.2.1"});
assert.equal(reportedBrowser(headers({"user-agent":"Mozilla/5.0 (iPhone) Version/17.4 Mobile/AB Safari/604.1"})),"Safari 17.4");
assert.equal(reportedLoginIP(headers({"x-forwarded-for":"<script>, 192.0.2.1"})),"");
assert.equal(reportedLoginIP(headers({"x-forwarded-for":"256.1.1.1"})),"");
assert.equal(reportedLoginIP(headers({"cf-connecting-ip":"2001:db8:0:0::1"})),"2001:db8::1");
assert.deepEqual(loginDeviceDetails(headers({"user-agent":"Mozilla/5.0"})),{});
console.log("Login audit: model when available, browser/version fallback, normalized reported IP, success/failure, no raw UA or forwarding chain.");

