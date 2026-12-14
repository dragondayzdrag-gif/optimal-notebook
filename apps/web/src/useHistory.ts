import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildHistory, sources, type Snapshot, type Snapshots, type Source } from './history';

type Status='loading'|'ok'|'partial'|'error'|'unconfigured';
const localPage=location.protocol==='http:' && ['localhost','127.0.0.1'].includes(location.hostname);

function sameRows<T extends object>(before:T[]|undefined,after:T[]|undefined) {
  if(!before || !after) return before===after;
  return before.length===after.length && before.every((row,i)=>{
    const keys=Object.keys(row) as (keyof T)[];
    return keys.length===Object.keys(after[i]).length && keys.every(k=>row[k]===after[i][k]);
  });
}

// Записи доступны только в памяти этой страницы. Адрес сервера синхронизации здесь не используется.
export function useHistory() {
  const [snapshots,setSnapshots]=useState<Snapshots>({});
  const [state,setState]=useState<Partial<Record<Source,Status>>>({});
  const pending=useRef(new Map<Source,AbortController>());
  const disabled=useRef(!localPage);
  const read=useCallback(async(source:Source,quiet=false)=>{
    if(disabled.current || pending.current.has(source)) return;
    const controller=new AbortController();
    pending.current.set(source,controller);
    function status(value:Status) {
      setState(s=>s[source]===value?s:{...s,[source]:value});
    }
    if(!quiet) status('loading');
    try {
      const response=await fetch('/api/local-history/'+source,{
        headers:{'X-VT-History':'1'},credentials:'omit',cache:'no-store',redirect:'error',mode:'same-origin',
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(45000)])
      });
      if(controller.signal.aborted) return;
      if(source==='library' && (response.status===404 || response.headers.get('content-type')?.includes('text/html'))) {
        disabled.current=true;
        setState({});
        setSnapshots({});
        return;
      }
      if(!response.ok) throw Error();
      const data:Snapshot=await response.json();
      if(controller.signal.aborted || disabled.current) return;
      if(data.status==='unconfigured') {
        setSnapshots(prev=>({...prev,[source]:undefined}));
        status('unconfigured');
        return;
      }
      if(!Array.isArray(data.notes) || (data.status && !['ok','partial'].includes(data.status))) throw Error();
      // Тихая проверка библиотеки не перестраивает индекс остальных источников.
      setSnapshots(prev=>source==='library' && sameRows(prev.library?.notes,data.notes) &&
        sameRows(prev.library?.folders,data.folders) ? prev : {...prev,[source]:data});
      status(data.status==='partial'?'partial':'ok');
    } catch {
      if(!controller.signal.aborted && !disabled.current) status('error');
    } finally {
      if(pending.current.get(source)===controller) pending.current.delete(source);
    }
  },[]);
  const refresh=useCallback(()=>{for(const source of sources) void read(source);},[read]);
  useEffect(()=>{
    if(disabled.current) return;
    const requests=pending.current;
    let active=true;
    const initial=window.setTimeout(async()=>{
      await read('library',true);
      if(active && !disabled.current) {
        void read('local');
        void read('notebook');
      }
    },0);
    const checkAgent=()=>{if(document.visibilityState==='visible')void read('library',true);};
    const interval=window.setInterval(checkAgent,30000);
    window.addEventListener('focus',checkAgent);
    window.addEventListener('online',refresh);
    return ()=>{
      active=false;
      window.clearTimeout(initial);
      window.clearInterval(interval);
      window.removeEventListener('focus',checkAgent);
      window.removeEventListener('online',refresh);
      for(const controller of requests.values()) controller.abort();
      requests.clear();
    };
  },[read,refresh]);
  const history=useMemo(()=>buildHistory(snapshots),[snapshots]);
  const loading=sources.some(s=>state[s]==='loading');
  return {...history,enabled:Object.keys(state).length>0,loading,state,refresh};
}
export type HistoryFeed=ReturnType<typeof useHistory>;
