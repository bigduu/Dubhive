import { expect, test } from 'bun:test'
import { bindCommandForm } from '../apps/web/form-kit.js'
import { createDialogs } from '../apps/web/dialog.js'

test('a closed or disabled form cannot validate or submit commands', () => {
  const form = { isConnected:false }, fields = { disabled:false }, fail = {}
  const submit = () => form.onsubmit({preventDefault(){},submitter:{value:'save'}})
  let blocked = false, attempts = 0
  const sent = []
  bindCommandForm(form, {
    fields, fail, blocked:() => blocked,
    onSubmit(data, action, owner) {
      attempts++
      if (attempts === 1) throw new Error('需要确认')
      return {data,action,owner}
    },
    mutate:(...args) => sent.push(args),
  })
  submit()
  form.isConnected = true
  fields.disabled = true
  submit()
  fields.disabled = false
  blocked = true
  submit()
  expect(attempts).toBe(0)
  blocked = false
  submit()
  expect(fail).toEqual({hidden:false,textContent:'需要确认'})
  expect(sent).toHaveLength(0)
  submit()
  expect(fail).toEqual({hidden:true,textContent:''})
  expect(sent).toEqual([[{data:expect.any(FormData),action:'save',owner:form},fail,fields]])
})

test('a deferred dialog request cannot mount after its session is cleared', () => {
  const host = createDialogs({},{
    context:() => ({board:null}), blocked:() => false, saving:() => false,
  })
  host.dialog({title:'项目设置'})
  host.watchDialog()
  expect(host.current).toBeNull()
})
