import { readFileSync } from 'node:fs';
import { HttpError } from './nodes.js';

const rootGroup='MCII节点共享';
const reserved=new Set(['DIRECT','REJECT','GLOBAL','PASS','COMPATIBLE']);
const healthUrl='https://www.gstatic.com/generate_204';
const baseGroups=[
  ['MCII节点共享','select',true,['♻️ 自动选择','🚑 故障转移']],
  ['♻️ 自动选择','url-test',true,[]],['🚑 故障转移','fallback',true,[]],
  ['🌩️ Cloudflare','select',false,['MCII节点共享','DIRECT']],
  ['🇨🇳 国内网站','select',false,['DIRECT','MCII节点共享']],
  ['🛑 拦截广告','select',false,['REJECT','DIRECT']],
  ['🐟 漏网之鱼','select',false,['MCII节点共享','DIRECT']]
];
const defaultRules=readFileSync(new URL('../data/default-rules.txt',import.meta.url),'utf8').split(/\r?\n/)
  .map(line=>line.trim().replaceAll('__PROXY__',rootGroup)).filter(line=>line && !line.startsWith('#'));
const bootstrap=['223.5.5.5','119.29.29.29'];
export const officialProfile={
  id:0,name:'官方默认规则',readonly:true,routingEnabled:true,dnsEnabled:true,dnsServers:[],rules:defaultRules,
  groups:baseGroups.map(([name,type,includeAll,groups])=>({name,type,includeAll,groups,countries:[],countryGroups:name===rootGroup,interval:300,tolerance:50}))
};

const invalid=message=>{ throw new HttpError(422,message); };

function list(value,limit,check,label) {
  if (!Array.isArray(value) || (limit !== null && limit !== Infinity && value.length>limit) || !value.every(check)) invalid(label+'格式有误');
  return [...new Set(value)];
}

export function validateProfile(input) {
  if (!input || typeof input!=='object') invalid('规则配置无效');
  const name=typeof input.name==='string' ? input.name.trim() : '';
  if (!name || name.length>80 || /[\u0000-\u001f]/.test(name)) invalid('规则名称无效');
  const groups=(input.groups ?? officialProfile.groups);
  if (!Array.isArray(groups) || !groups.length) invalid('策略组数量无效');
  const groupName=value=>typeof value==='string' && value.length<=100 && Boolean(value.trim()) && !/[,\u0000-\u001f]/.test(value);
  const normalized=groups.map(group=>{
    if (!groupName(group?.name) || reserved.has(group.name) || !['select','url-test','fallback','load-balance'].includes(group.type)) invalid('策略组无效');
    const interval=group.interval ?? 300,tolerance=group.tolerance ?? 50;
    if (!Number.isInteger(interval) || interval<60 || interval>86400 || !Number.isInteger(tolerance) || tolerance<0 || tolerance>1000) invalid('策略组间隔或容差无效');
    return {name:group.name,type:group.type,includeAll:group.includeAll===true,countryGroups:group.type==='select' && group.countryGroups===true,
      groups:list(group.groups ?? [],Infinity,groupName,'策略组引用'),countries:list(group.countries ?? [],Infinity,item=>typeof item==='string' && /^[A-Z]{2}$/.test(item),'国家或地区'),
      interval,tolerance};
  });
  const byName=new Map(normalized.map(group=>[group.name,group]));
  if (byName.size!==normalized.length || !byName.has(rootGroup)) invalid(`策略组名称需唯一，且包含 ${rootGroup}`);
  const visiting=new Set(),checked=new Set();
  function check(name) {
    if (reserved.has(name) || checked.has(name)) return;
    if (visiting.has(name) || !byName.has(name)) invalid('策略组存在循环或引用不存在的组');
    visiting.add(name);
    for (const ref of byName.get(name).groups) check(ref);
    visiting.delete(name);
    checked.add(name);
  }
  for (const name of byName.keys()) check(name);
  const known=new Set([...reserved,...byName.keys()]);
  const rules=list(input.rules ?? officialProfile.rules,Infinity,value=>{
    if (typeof value!=='string' || value.length>500 || /[\u0000-\u001f]/.test(value)) return false;
    const parts=value.split(',');
    const destination=parts.at(-1)==='no-resolve' ? parts.at(-2) : parts.at(-1);
    return known.has(destination) && (parts[0]==='MATCH' && parts.length===2 ||
      /^(DOMAIN|DOMAIN-SUFFIX|DOMAIN-KEYWORD|IP-CIDR|IP-CIDR6|GEOIP|SRC-IP-CIDR|DST-PORT|SRC-PORT|NETWORK)$/.test(parts[0]) && parts.length>=3 && parts.length<=4);
  },'规则');
  const dnsServers=list(input.dnsServers ?? [],Infinity,value=>typeof value==='string' && value.length<=180 && /^(?:(?:https|tls|quic):\/\/)?[\w.:/[\]-]+$/i.test(value),'DNS');
  return {name,routingEnabled:input.routingEnabled!==false,dnsEnabled:input.dnsEnabled!==false,dnsServers,rules,groups:normalized};
}

const labels=new Intl.DisplayNames(['zh-CN'],{type:'region'});
const flagEmoji=code=>code.replace(/[A-Z]/g,ch=>String.fromCodePoint(0x1F1E6+ch.charCodeAt(0)-65));

const officialRulesBlock='rules:\n'+officialProfile.rules.map(r=>'  - '+JSON.stringify(r)).join('\n');
const defaultDnsBlock='dns:\n  enable: true\n  ipv6: false\n  default-nameserver:\n'+
  bootstrap.map(s=>'    - '+JSON.stringify(s)).join('\n')+
  '\n  nameserver:\n'+
  bootstrap.map(s=>'    - '+JSON.stringify(s)).join('\n');

export function renderProfile(nodes,profile=officialProfile) {
  const groups=profile.routingEnabled ? profile.groups : [officialProfile.groups[0]];
  const names=new Set([...reserved,...groups.map(group=>group.name)]);
  const proxies=[],countryMembers=new Map();
  const uniqueName=base=>{
    let name=base;
    for(let index=2;names.has(name);index++) name=base+' ('+index+')';
    names.add(name);
    return name;
  };
  for (const {config,exitCountry} of nodes) {
    const name=uniqueName(config.name);
    proxies.push({...config,name});
    if (exitCountry && /^[A-Z]{2}$/.test(exitCountry)) {
      if (!countryMembers.has(exitCountry)) countryMembers.set(exitCountry,[]);
      countryMembers.get(exitCountry).push(name);
    }
  }
  const automatic=groups.some(group=>group.countryGroups) ? [...countryMembers].map(([code,members])=>({
    name:uniqueName(`${flagEmoji(code)} ${labels.of(code)}组`),type:'url-test',url:healthUrl,interval:300,tolerance:50,proxies:members
  })) : [];
  const allNodes=proxies.map(node=>node.name);
  const proxyGroups=groups.map(group=>{
    const members=profile.routingEnabled ? [...group.groups,
      ...(group.countryGroups ? automatic.map(country=>country.name):[]),
      ...(group.includeAll ? allNodes : group.countries.flatMap(code=>countryMembers.get(code) ?? []))] : allNodes;
    return {name:group.name,type:group.type,proxies:members.length ? [...new Set(members)] : ['DIRECT'],
      ...(group.type==='select' ? {} : {url:healthUrl,interval:group.interval,...(group.type==='url-test' && {tolerance:group.tolerance})})};
  });

  const parts=[];
  if (proxies.length) {
    parts.push('proxies:\n'+proxies.map(p=>'  - '+JSON.stringify(p)).join('\n'));
  } else {
    parts.push('proxies: []');
  }

  const allGroups=[...proxyGroups,...automatic];
  parts.push('proxy-groups:\n'+allGroups.map(g=>'  - '+JSON.stringify(g)).join('\n'));

  if (profile.routingEnabled && profile.rules===officialProfile.rules) {
    parts.push(officialRulesBlock);
  } else {
    const rules=profile.routingEnabled ? [...profile.rules] : [];
    if (!rules.at(-1)?.startsWith('MATCH,')) rules.push('MATCH,'+rootGroup);
    parts.push('rules:\n'+rules.map(r=>'  - '+JSON.stringify(r)).join('\n'));
  }

  if (profile.dnsEnabled) {
    if (!profile.dnsServers.length) {
      parts.push(defaultDnsBlock);
    } else {
      parts.push(
        'dns:\n  enable: true\n  ipv6: false\n  default-nameserver:\n'+
        bootstrap.map(s=>'    - '+JSON.stringify(s)).join('\n')+
        '\n  nameserver:\n'+
        profile.dnsServers.map(s=>'    - '+JSON.stringify(s)).join('\n')
      );
    }
  }
  return parts.join('\n')+'\n';
}

export function migrateLegacyProfile(settings) {
  if (!settings || typeof settings!=='object') return settings;
  const swap=value=>value==='NodePool' ? rootGroup : value;
  return {
    ...settings,
    groups:Array.isArray(settings.groups)
      ? settings.groups.map(group=>({
          ...group,
          name:swap(group.name),
          groups:Array.isArray(group.groups) ? group.groups.map(swap) : []
        }))
      : settings.groups,
    rules:Array.isArray(settings.rules)
      ? settings.rules.map(rule=>{
          if (typeof rule!=='string') return rule;
          const parts=rule.split(',');
          const idx=parts.at(-1)==='no-resolve' ? parts.length-2 : parts.length-1;
          if (idx>=0 && parts[idx]==='NodePool') parts[idx]=rootGroup;
          return parts.join(',');
        })
      : settings.rules
  };
}
