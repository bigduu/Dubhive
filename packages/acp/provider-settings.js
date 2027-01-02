// Treat the entire browser payload as untrusted, even after decryption.
// A new endpoint must come with its own key. Never inherit another login.
const local = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/v1$/;
const providerNames = ['openai','anthropic','gemini'];
const fail = () => { throw Object.assign(Error('Invalid provider settings'), {code:'configuration_failed'}); };

export function providerSettings(id,value) {
  if (!value || !Object.keys(value).every(k=>['model','baseUrl','apiKey','provider','trustBridge'].includes(k))) fail();
  const {model,baseUrl,apiKey='',provider='openai',trustBridge} = value;
  if (typeof model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(model) || model.includes('//') ||
      typeof apiKey !== 'string' || !/^[!-~]{0,1023}$/.test(apiKey) ||
      typeof baseUrl !== 'string' || baseUrl.length>512 || /[%?#@\\\s]/.test(baseUrl)) fail();
  const requiredConsent = id==='zcode' && apiKey ? true : undefined;
  if (trustBridge!==requiredConsent) fail();
  if (provider==='magpie') {
    if (!local.test(baseUrl)) fail();
  } else if (!providerNames.includes(provider) || (provider!=='openai' && (id!=='bamboo' || baseUrl))) fail();
  if (!baseUrl) {
    if (id!=='bamboo' || !apiKey) fail();
  } else {
    if (!URL.canParse(baseUrl)) fail();
    const url = new URL(baseUrl);
    if (local.test(baseUrl)) {
      if (url.href!==baseUrl || (apiKey && provider!=='magpie')) fail();
    } else if (!apiKey || !baseUrl.startsWith('https://') || url.username || url.password ||
        baseUrl.includes('..') || baseUrl.slice(8).includes('//') ||
        !/^[a-zA-Z0-9._~/-]*$/.test(url.pathname) || url.hostname==='localhost' ||
        url.hostname.startsWith('[') || /^\d+\./.test(url.hostname)) fail();
  }
  return {baseUrl,model,apiKey,provider};
}
