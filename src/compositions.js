import { createHash } from 'node:crypto';

const credentialFields=['username','user','password','uuid','token','auth','auth-str','auth_str','private-key','obfs-password','psk'];

function credentials(config) {
  const values=credentialFields.filter(key=>typeof config[key]==='string' && config[key]).map(key=>[key,config[key]]);
  if (!values.some(([key])=>key!=='username' && key!=='user')) return null;
  return createHash('sha256').update(JSON.stringify([config.type,values])).digest('hex');
}

export function rememberNodes(nodes) {
  const counts=new Map();
  const entries=nodes.map(node=>{
    const key=credentials(node.config);
    if (key) counts.set(key,(counts.get(key) ?? 0)+1);
    return {id:node.id,name:node.config.name,protocol:node.config.type,credentials:key};
  });
  return new Map(entries.map(entry=>[entry.id,{...entry,credentials:counts.get(entry.credentials)===1 ? entry.credentials : null}]));
}

function add(index,key,node) {
  if (!key) return;
  const previous=index.get(key);
  index.set(key,previous===undefined ? node : null);
}

export function resolveSelections(selections,current) {
  const resolved=[];
  const available=new Map();
  let prunedCount=0;
  let updatedCount=0;
  let needsRebase=false;

  for (const selection of selections) {
    const source=current.get(selection.id);
    if (selection.follow===true) {
      if (!source?.available) {
        resolved.push({
          id:selection.id,
          title:source?.title ?? selection.title,
          providerId:source?.providerId ?? selection.providerId,
          version:selection.version,
          follow:true,
          status:'source_unavailable',
          nodes:[]
        });
        continue;
      }
      const checklist=[];
      for (const node of source.nodes) {
        checklist.push({
          originalId:node.id,
          id:node.id,
          name:node.config.name,
          previousName:node.config.name,
          protocol:node.config.type,
          country:node.exitCountry ?? null,
          status:'available',
          via:'follow'
        });
        if (!available.has(node.id) || (!available.get(node.id).exitCountry && node.exitCountry)) {
          available.set(node.id,node);
        }
      }
      if (source.version!==selection.version || source.title!==selection.title) {
        needsRebase=true;
      }
      resolved.push({
        id:selection.id,
        title:source.title,
        providerId:source.providerId,
        version:source.version,
        follow:true,
        status:source.version===selection.version ? 'current' : 'changed',
        nodes:checklist
      });
      continue;
    }

    const checklist=[];
    if (!source?.available) {
      resolved.push({
        id:selection.id,
        title:source?.title ?? selection.title,
        providerId:source?.providerId ?? selection.providerId,
        follow:false,
        status:'source_unavailable',
        nodes:(selection.nodes || []).map(({id,name,protocol})=>({originalId:id,name,protocol,status:'source_unavailable'}))
      });
      continue;
    }

    const idIndex=new Map(), credentialIndex=new Map(), nameIndex=new Map();
    for (const node of source.nodes) {
      idIndex.set(node.id,node);
      add(credentialIndex,credentials(node.config),node);
      add(nameIndex,node.config.name,node);
    }

    const seenInSource=new Set();
    let sourcePruned=0;
    let sourceUpdated=0;
    for (const before of selection.nodes || []) {
      const exact=idIndex.get(before.id);
      const credential=before.credentials ? credentialIndex.get(before.credentials) : undefined;
      const named=nameIndex.get(before.name);
      const node=exact ?? credential ?? named;
      if (node) {
        if (seenInSource.has(node.id)) {
          sourcePruned++;
          continue;
        }
        seenInSource.add(node.id);
        const via=exact ? 'id' : credential ? 'credentials' : 'name';
        if (node.id!==before.id || node.config.name!==before.name) sourceUpdated++;
        checklist.push({
          originalId:before.id,
          id:node.id,
          name:node.config.name,
          previousName:before.name,
          protocol:node.config.type,
          country:node.exitCountry ?? null,
          status:'available',
          via
        });
        if (!available.has(node.id) || (!available.get(node.id).exitCountry && node.exitCountry)) {
          available.set(node.id,node);
        }
      } else {
        // 刷新后未匹配且已不存在的旧节点直接清理删除，不再保留失效记录
        sourcePruned++;
      }
    }

    prunedCount+=sourcePruned;
    updatedCount+=sourceUpdated;
    if (sourcePruned>0 || sourceUpdated>0 || source.version!==selection.version || source.title!==selection.title) {
      needsRebase=true;
    }
    resolved.push({
      id:selection.id,
      title:source.title,
      providerId:source.providerId,
      version:source.version,
      follow:false,
      status:source.version===selection.version ? 'current' : 'changed',
      prunedCount:sourcePruned,
      updatedCount:sourceUpdated,
      nodes:checklist
    });
  }
  return {sources:resolved,nodes:[...available.values()],prunedCount,updatedCount,needsRebase};
}

export function rebaseSelections(selections,current) {
  const next=[];
  const followedSourceIds=[];
  let prunedCount=0;
  let updatedCount=0;
  let changed=false;

  for (const selection of selections || []) {
    const source=current.get(selection.id);
    if (selection.follow===true) {
      const nextTitle=source?.title ?? selection.title;
      const nextVersion=source?.available ? source.version : selection.version;
      const nextProvider=source?.providerId ?? selection.providerId;
      if (nextVersion!==selection.version || nextTitle!==selection.title || (selection.nodes && selection.nodes.length)) {
        changed=true;
      }
      next.push({id:selection.id,title:nextTitle,providerId:nextProvider,version:nextVersion,follow:true,nodes:[]});
      followedSourceIds.push(selection.id);
      continue;
    }

    if (!source?.available) {
      next.push({...selection,follow:false});
      continue;
    }

    const history=rememberNodes(source.nodes);
    const idIndex=new Map(), credentialIndex=new Map(), nameIndex=new Map();
    for (const node of source.nodes) {
      idIndex.set(node.id,node);
      add(credentialIndex,credentials(node.config),node);
      add(nameIndex,node.config.name,node);
    }

    const kept=[];
    const seen=new Set();
    for (const before of selection.nodes || []) {
      const exact=idIndex.get(before.id);
      const credential=before.credentials ? credentialIndex.get(before.credentials) : undefined;
      const named=nameIndex.get(before.name);
      const node=exact ?? credential ?? named;
      if (!node || seen.has(node.id)) {
        prunedCount++;
        changed=true;
        continue;
      }
      seen.add(node.id);
      if (node.id!==before.id || node.config.name!==before.name) {
        updatedCount++;
        changed=true;
      }
      const remembered=history.get(node.id);
      if (remembered) kept.push(remembered);
    }

    if (source.version!==selection.version || source.title!==selection.title) changed=true;
    if (kept.length) {
      next.push({id:selection.id,title:source.title,providerId:source.providerId,version:source.version,follow:false,nodes:kept});
    } else {
      // 该自选来源下已无任何存活节点，自动移除空来源引用
      changed=true;
    }
  }

  return {
    selections:next,
    sourceIds:next.map(s=>s.id),
    followedSourceIds:[...new Set(followedSourceIds)],
    sourceVersions:next.map(s=>s.version),
    prunedCount,
    updatedCount,
    changed
  };
}
