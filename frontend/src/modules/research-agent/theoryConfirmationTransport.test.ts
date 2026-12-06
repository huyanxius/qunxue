import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyTheoryPlanConfirmationReceipt, confirmPresentedTheoryPlan, readTheoryConfirmationCapability } from './researchAgentApi'

const shown={
  proposal_id:'5473d3e1-c23f-47ee-b1ae-c177653f21bb',
  proposal_hash:'sha256:'+'3'.repeat(64),
  source_run_id:'f6fded1b-a5fb-4dd7-b29c-55d593097d2e',
  source_turn_id:'f60a7517-1d3d-455a-ab41-6e0237b8bc1f',
  match_run_id:'e8a82efa-9bff-5010-a856-c6c6ef0385b3',
  match_snapshot_version:1,
  knowledge_release_id:'synthetic-release',
}
const command={conversationId:'scope/conversation',taskId:'scope/task',
  shown,idempotencyKey:'dcd5b6dd-1c62-4306-a61e-ebdffa777393'}
const established={receipt_id:'285a23bd-fd0a-579f-a71a-d20c9dabb0cb',
  confirmed_at:'2026-12-04T12:00:00Z',revoked_at:null}
const application={conversationId:command.conversationId,taskId:command.taskId,
  receiptId:established.receipt_id,idempotencyKey:command.idempotencyKey}
const saved={receipt_id:established.receipt_id,theory_plan_id:'24154437-9e48-4415-a466-90345006ef42'}
const path='/api/agent/conversations/scope%2Fconversation/theory-plan-confirmation-receipts'
function json(value:unknown,status=200){
  return new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}})
}
afterEach(()=>vi.unstubAllGlobals())
describe('server-declared theory confirmation',()=>{
  it.each([true,false])('preserves an explicit enabled=%s without deriving permission from display',async enabled=>{
    const fetch=vi.fn(async (_: RequestInfo|URL,_init:RequestInit)=>json({enabled}))
    vi.stubGlobal('fetch',fetch)
    await expect(readTheoryConfirmationCapability(command.conversationId,command.taskId)).resolves.toEqual({enabled,applyEnabled:false})
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url,init]=fetch.mock.calls[0]
    expect(new URL(String(url)).pathname).toBe(path+'/capability')
    expect(new URL(String(url)).searchParams.get('task_id')).toBe('scope/task')
    expect(init).toMatchObject({method:'GET',credentials:'include',cache:'no-store'})
  })

  it('does not interpret an old server 404 or malformed JSON as explicit legacy off',async ()=>{
    const fetch=vi.fn().mockResolvedValueOnce(json({},404)).mockResolvedValueOnce(json({enabled:'false'}))
    vi.stubGlobal('fetch',fetch)
    await expect(readTheoryConfirmationCapability(command.conversationId,command.taskId)).rejects.toThrow()
    await expect(readTheoryConfirmationCapability(command.conversationId,command.taskId)).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('only offers formal application under an explicit and consistent new capability',async ()=>{
    const fetch=vi.fn().mockResolvedValueOnce(json({enabled:true,apply_enabled:true}))
      .mockResolvedValueOnce(json({enabled:false,apply_enabled:true}))
      .mockResolvedValueOnce(json({enabled:true,apply_enabled:'true'}))
      .mockResolvedValueOnce(json({enabled:true,apply_enabled:false}))
    vi.stubGlobal('fetch',fetch)
    await expect(readTheoryConfirmationCapability(command.conversationId,command.taskId)).resolves.toEqual({enabled:true,applyEnabled:true})
    await expect(readTheoryConfirmationCapability(command.conversationId,command.taskId)).rejects.toThrow()
    await expect(readTheoryConfirmationCapability(command.conversationId,command.taskId)).rejects.toThrow()
    await expect(readTheoryConfirmationCapability(command.conversationId,command.taskId)).resolves.toEqual({enabled:true,applyEnabled:false})
  })

  it('keeps exact shown provenance and the caller-owned key, for 201 and same-key 200',async ()=>{
    const fetch=vi.fn().mockResolvedValueOnce(json(established,201)).mockResolvedValueOnce(json(established))
    vi.stubGlobal('fetch',fetch)
    const expected={kind:'recorded',receiptId:established.receipt_id,confirmedAt:established.confirmed_at}
    await expect(confirmPresentedTheoryPlan(command)).resolves.toEqual(expected)
    await expect(confirmPresentedTheoryPlan(command)).resolves.toEqual(expected)
    expect(fetch).toHaveBeenCalledTimes(2)
    for(const [url, init] of fetch.mock.calls){
      expect(new URL(String(url)).pathname).toBe(path)
      expect(init).toMatchObject({method:'POST',credentials:'include'})
      expect(new Headers(init.headers).get('Idempotency-Key')).toBe(command.idempotencyKey)
      expect(JSON.parse(String(init.body))).toEqual({task_id:command.taskId,message:'确认',shown})
    }
  })

  it.each([404,409,422,503])('does not retry or fall back on rejected HTTP %i',async status=>{
    const fetch=vi.fn(async ()=>json({},status))
    vi.stubGlobal('fetch',fetch)
    await expect(confirmPresentedTheoryPlan(command)).resolves.toEqual({kind:'rejected',status})
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does not consider a malformed or revoked outcome to be recorded',async ()=>{
    const fetch=vi.fn(async ()=>json({...established,revoked_at:'2026-12-04T13:00:00Z'}))
    vi.stubGlobal('fetch',fetch)
    await expect(confirmPresentedTheoryPlan(command)).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('won’t dispatch after its account/view owner cancels',async ()=>{
    const fetch=vi.fn()
    const controller=new AbortController()
    controller.abort()
    vi.stubGlobal('fetch',fetch)
    await expect(confirmPresentedTheoryPlan(command,controller.signal)).rejects.toMatchObject({name:'AbortError'})
    expect(fetch).not.toHaveBeenCalled()
  })

  it('applies the exact linked receipt and same issuance key, accepting only real 201 or replay 200',async ()=>{
    const fetch=vi.fn().mockResolvedValueOnce(json(saved,201)).mockResolvedValueOnce(json(saved))
    vi.stubGlobal('fetch',fetch)
    const expected={kind:'applied',theoryPlanId:saved.theory_plan_id}
    await expect(applyTheoryPlanConfirmationReceipt(application)).resolves.toEqual(expected)
    await expect(applyTheoryPlanConfirmationReceipt(application)).resolves.toEqual(expected)
    expect(fetch).toHaveBeenCalledTimes(2)
    for(const [url,init] of fetch.mock.calls){
      expect(new URL(String(url)).pathname).toBe(path+'/'+established.receipt_id+'/apply')
      expect(init).toMatchObject({method:'POST',credentials:'include'})
      expect(new Headers(init.headers).get('Idempotency-Key')).toBe(command.idempotencyKey)
      expect(JSON.parse(String(init.body))).toEqual({task_id:command.taskId})
    }
  })

  it.each([401,404,409,503])('does not retry or fall back on rejected application HTTP %i',async status=>{
    const fetch=vi.fn(async ()=>json({},status))
    vi.stubGlobal('fetch',fetch)
    await expect(applyTheoryPlanConfirmationReceipt(application)).resolves.toEqual({kind:'rejected',status})
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each([
    [established,200],
    [saved,202],
    [{...saved,receipt_id:shown.proposal_id},201],
    [{...saved,theory_plan_id:'not-a-plan'},201],
  ])('does not announce an application from a receipt alone, an unrelated plan, or status %j %i',async (result,status)=>{
    const fetch=vi.fn(async ()=>json(result,status))
    vi.stubGlobal('fetch',fetch)
    await expect(applyTheoryPlanConfirmationReceipt(application)).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does not dispatch formal application after cancellation',async ()=>{
    const fetch=vi.fn()
    const controller=new AbortController()
    controller.abort()
    vi.stubGlobal('fetch',fetch)
    await expect(applyTheoryPlanConfirmationReceipt(application,controller.signal)).rejects.toMatchObject({name:'AbortError'})
    expect(fetch).not.toHaveBeenCalled()
  })
})
