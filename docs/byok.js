import {decode,decodeStudy,prompt} from './generation.js';
import {WORKER_URL} from './ai-config.js';

// Only these destinations can receive credentials. Never accept a URL from storage or a request.
export const providers={
  deepseek:{name:'DeepSeek API',model:'deepseek-flash',endpoint:'https://api.deepseek.com/chat/completions',link:'https://platform.deepseek.com/api_keys',note:'Нужен ключ платформы DeepSeek. Запросы оплачиваются по её тарифу. Для ключа Яндекса откройте Lectum через Запуск.cmd и выберите DeepSeek · Yandex AI Studio.'},
  gemini:{name:'Google AI Studio',model:'gemini-3.8-flash',endpoint:'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',link:'https://aistudio.google.com/apikey',note:'Бесплатная квота зависит от региона и проекта. Google может использовать данные бесплатного тарифа для улучшения продуктов.'},
  glm:{name:'Z.ai',model:'glm-4.7-flash',endpoint:'https://api.z.ai/api/paas/v4/chat/completions',link:'https://z.ai/manage-apikey/apikey-list',note:'GLM-4.7-Flash указана в бесплатном тарифе Z.ai. FlashX тарифицируется отдельно. Для подключения используйте Запуск.cmd.'},
  groq:{name:'Groq',model:'openai/gpt-oss-120b',endpoint:'https://api.groq.com/openai/v1/chat/completions',link:'https://console.groq.com/keys',note:'Проверьте лимиты модели в консоли Groq. Доступность зависит от региона.'},
  qwen:{name:'Alibaba Cloud · Сингапур',model:'qwen-flash',endpoint:'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions',link:'https://modelstudio.console.alibabacloud.com/',note:'Стартовая квота ограничена. Во избежание списаний включите Free Quota Only в Model Studio, если доступно.'},
  ollama:{name:'Ollama',model:'qwen3:4b',endpoint:'http://127.0.0.1:11434/api/chat',link:'https://ollama.com/download',note:'Без API-ключа. Модель работает на вашем компьютере; скорость зависит от его ресурсов. Откройте Lectum через Запуск.cmd.'},
  custom:{name:'Свой OpenAI-compatible API',model:'',endpoint:'',link:'',note:'Подключите любую модель с API, совместимым с форматом OpenAI Chat Completions. Укажите полный URL endpoint, точный ID модели и ключ. Проверьте CORS: браузер должен разрешать запросы с сайта Lectum.'}
};
export const validModel=model=>typeof model==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,119}$/.test(model);

function validEndpoint(value){
  if(typeof value!=='string'||value.length>2048)return false;
  try{const u=new URL(value);return (u.protocol==='https:' || (u.protocol==='http:' && ['localhost','127.0.0.1'].includes(u.hostname))) && !u.username && !u.password && !u.hash;}catch{return false;}
}
export function validConfig(c){
  if(!c||!Object.hasOwn(providers,c.provider)||!validModel(c.model))return false;
  if(c.provider==='ollama')return ['qwen3:4b','qwen3:8b','qwen3:1.7b'].includes(c.model);
  if(typeof c.key!=='string'||! /^[!-~]{1,1024}$/.test(c.key))return false;
  return c.provider==='custom'?validEndpoint(c.endpoint):true;
}
export async function generate(config,{text,level,study=0,synthesis=false},signal,request=fetch){
  if(!validConfig(config))return {error:'Проверьте настройки модели и ключ.'};
  const {provider,model}=config;
  const {name}=providers[provider];
  const endpoint=provider==='custom'?config.endpoint:providers[provider].endpoint;
  const offline=provider==='ollama';
  const messages=[{role:'system',content:prompt(level,study,synthesis)},{role:'user',content:text}];
  const body=offline?{model,messages,stream:false,think:false,format:'json',options:{num_ctx:16384,num_predict:8192,temperature:0.2}}:{model,messages,max_tokens:8192};
  if(provider==='glm')body.thinking={type:'disabled'};
  if(provider==='groq'&&model.includes('gpt-oss'))body.reasoning_effort='low';
  const headers={'Content-Type':'application/json'};
  if(!offline)headers.Authorization=`Bearer ${config.key}`;
  try {
    const response=await request(endpoint,{method:'POST',signal:AbortSignal.any([signal,AbortSignal.timeout(offline?900000:240000)]),headers,redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',body:JSON.stringify(body)});
    if(!response.ok){
      const message=({401:'Ключ не принят. Проверьте его в настройках.',403:'Доступ закрыт. Проверьте регион и права проекта.',404:'Модель не найдена. Проверьте её идентификатор.',429:'Достигнут лимит запросов или токенов. Проверьте квоту.',413:'Превышен объём запроса.',524:'Z.ai не успел обработать фрагмент. Lectum попробует автоматически уменьшить его.',})[response.status];
      return {error:`${name} (${response.status}). ${message||'Проверьте модель и доступность сервиса.'}`,split:response.status===413};
    }
    const responseBody=await response.json();
    const choice=offline?responseBody:responseBody.choices?.[0];
    if((choice?.finish_reason||choice?.done_reason)==='length')return {split:true,error:`${name} достиг лимита длины ответа.`};
    const content=choice?.message?.content;
    if(!content)return {error:`${name} не вернул текст.`};
    try {return study?{study:decodeStudy(content,study)}:{part:decode(content)};}
    catch{return {split:true,error:`${name} вернул ответ в неподходящем формате.`};}
  }catch(error){
    if(signal.aborted)throw error;
    if(error.name==='TimeoutError')return {error:`${name} не успел завершить запрос.`};
    return {error:offline?'Запустите Ollama и проверьте установку модели.':`Нет связи с ${name}. Проверьте интернет и регион. При ограничениях браузера откройте Lectum через Запуск.cmd.`};
  }
}


// Встроенная модель Lectum: ключ хранится только в Cloudflare Worker.
export async function generateBuiltin({text,level,study=0,synthesis=false},signal,request=fetch){
  if(!/^https:\/\/[^/]+\.workers\.dev$/.test(WORKER_URL)||WORKER_URL.includes('YOUR-SUBDOMAIN'))
    return {error:'Сначала укажите адрес опубликованного Cloudflare Worker в docs/ai-config.js.'};
  const messages=[{role:'system',content:prompt(level,study,synthesis)},{role:'user',content:text}];
  try{
    const response=await request(`${WORKER_URL}/api/lecture`,{
      method:'POST',signal:AbortSignal.any([signal,AbortSignal.timeout(240000)]),
      headers:{'Content-Type':'application/json'},redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',
      body:JSON.stringify({messages})
    });
    if(!response.ok){
      let providerMessage='';
      try{
        const details=await response.json();
        if(typeof details.providerMessage==='string')providerMessage=` Подробности Z.ai: ${details.providerMessage}`;
      }catch{}
      const message=({401:'Ключ GLM не принят. Проверьте секрет GLM_API_KEY в Cloudflare.',403:'Cloudflare отклонил запрос. Проверьте разрешённый адрес сайта.',404:'Адрес Worker или маршрут API не найден.',429:'После нескольких повторов Z.ai всё ещё отклоняет запрос. Возможно, общая очередь занята или исчерпана квота.',413:'Слишком большой запрос.',524:'Z.ai не успел обработать фрагмент. Lectum попробует автоматически уменьшить его.'})[response.status];
      return {error:`Встроенная GLM-4.7-Flash (${response.status}). ${message||'Проверьте настройки Cloudflare и доступность Z.ai.'}${providerMessage}`,split:response.status===413||response.status===524};
    }
    const data=await response.json();
    const choice=data.choices?.[0];
    if(choice?.finish_reason==='length')return {split:true,error:'GLM-4.7-Flash достигла лимита длины ответа.'};
    const content=choice?.message?.content;
    if(typeof content!=='string'||!content.trim())return {error:'GLM-4.7-Flash не вернула текст.'};
    try{return study?{study:decodeStudy(content,study)}:{part:decode(content)};}
    catch{return {split:true,error:'GLM-4.7-Flash вернула ответ в неподходящем формате.'};}
  }catch(error){
    if(signal.aborted)throw error;
    if(error.name==='TimeoutError')return {error:'GLM-4.7-Flash не успела завершить запрос.'};
    return {error:'Нет связи с Cloudflare Worker или Z.ai. Проверьте адрес Worker, CORS и интернет.'};
  }
}
