import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'
import { useForm, useFormCallbacks } from './form-hook'

interface TestModel {
  text: string
}

/** Renders a form in a component with a `count` of its own, which its callbacks are called with. */
function renderForm() {
  const onChange = vi.fn()
  const onValidatedChange = vi.fn()
  const { result } = renderHook(() => {
    const [count, setCount] = useState(0)
    const form = useForm<TestModel>({ text: '' }, {})
    useFormCallbacks(form.form, {
      onChange: model => onChange(model.text, count),
      onValidatedChange: model => onValidatedChange(model.text, count),
    })
    return { ...form, setCount }
  })
  return { result, onChange, onValidatedChange }
}

describe('client/forms/form-hook/useFormCallbacks', () => {
  test('reports nothing until the form changes', () => {
    const { result, onChange, onValidatedChange } = renderForm()
    act(() => result.current.setCount(1))

    expect(onChange).not.toHaveBeenCalled()
    expect(onValidatedChange).not.toHaveBeenCalled()
  })

  test('reports a change made in the same render as the callbacks change', () => {
    const { result, onChange, onValidatedChange } = renderForm()
    act(() => {
      result.current.setInputValue('text', 'a')
      result.current.setCount(1)
    })

    expect(onChange).toHaveBeenLastCalledWith('a', 1)
    expect(onValidatedChange).toHaveBeenLastCalledWith('a', 1)
  })
})
