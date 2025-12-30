import { createElement, useMemo, type ComponentType } from 'react';
import type { SchemaElement, ControlRef, LayoutElement, DeriveProps, DeriveHidden } from './types';
import {
  useFormSchema,
  useFormValue,
  useFormValuesByKeys,
  useFormActions,
  useFormError,
  useFormContext,
} from './form-store';

// =============================================================================
// Types
// =============================================================================

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type InputRegistry = Record<string, ComponentType<any>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type LayoutRegistry = Record<string, ComponentType<any>>;
export type PropTransformers = Record<
  string,
  (props: Record<string, unknown>) => Record<string, unknown>
>;

interface RenderElementsProps {
  /** Array of schema elements to render */
  elements: SchemaElement[];
  /** Registry mapping input type names to React components */
  inputs: InputRegistry;
  /** Registry mapping layout type names to React components */
  layouts: LayoutRegistry;
  /** Optional prop transformers to customize how props are passed to input components */
  propTransformers?: PropTransformers;
}

// =============================================================================
// Utility: Check if hidden is a DeriveHidden object
// =============================================================================

function isDeriveHidden(hidden: boolean | DeriveHidden | undefined): hidden is DeriveHidden {
  return typeof hidden === 'object' && hidden !== null && 'deps' in hidden && 'compute' in hidden;
}

// =============================================================================
// Connected Control
// =============================================================================

function ConnectedControl({
  controlKey,
  inputs,
  propTransformers,
}: {
  controlKey: string;
  inputs: InputRegistry;
  propTransformers?: PropTransformers;
}): JSX.Element | null {
  const schema = useFormSchema();
  const value = useFormValue(controlKey);
  const error = useFormError(controlKey);
  const { setValue, clearError } = useFormActions();
  const context = useFormContext();

  const control = schema?.controls[controlKey];

  // Get deps from deriveProps and hidden
  const deriveProps = control?.deriveProps;
  const hidden = control?.hidden;

  // Combine all deps to watch (deduplicated)
  const allDeps = useMemo(() => {
    const deps = new Set<string>();
    if (deriveProps) {
      for (const dep of deriveProps.deps) deps.add(dep);
    }
    if (isDeriveHidden(hidden)) {
      for (const dep of hidden.deps) deps.add(dep);
    }
    return Array.from(deps);
  }, [deriveProps, hidden]);

  // Subscribe only to the keys we need
  const watchedValues = useFormValuesByKeys(allDeps);

  // Compute derived props (with context)
  const derivedProps = useMemo(() => {
    if (!deriveProps) return {};
    return deriveProps.compute(watchedValues, context);
  }, [deriveProps, watchedValues, context]);

  // Compute hidden state (with context)
  const isHidden = useMemo(() => {
    if (isDeriveHidden(hidden)) {
      const values: Record<string, unknown> = {};
      for (const dep of hidden.deps) {
        values[dep] = watchedValues[dep];
      }
      return hidden.compute(values, context);
    }
    return hidden === true;
  }, [hidden, watchedValues, context]);

  // Early return if hidden
  if (isHidden) return null;

  if (!control) {
    return <div>Unknown control: {controlKey}</div>;
  }

  const inputType = control.input;
  const ControlComponent = inputType ? inputs[inputType] : undefined;

  if (!ControlComponent) {
    return <div>No renderer for input type: {inputType ?? 'unknown'}</div>;
  }

  // Build the final props: static props + derived props + value/onChange/error
  let finalProps: Record<string, unknown> = {
    ...control.props,
    ...derivedProps,
    value,
    onChange: (newValue: unknown) => {
      setValue(controlKey, newValue);
      // Clear error when user changes value
      if (error) clearError(controlKey);
    },
    error,
  };

  // Apply prop transformer if one exists for this input type
  const transformer = inputType && propTransformers?.[inputType];
  if (transformer) {
    finalProps = transformer(finalProps);
  }

  return createElement(ControlComponent, finalProps);
}

// =============================================================================
// Element Renderer
// =============================================================================

function ElementRenderer({
  element,
  inputs,
  layouts,
  propTransformers,
}: {
  element: SchemaElement;
  inputs: InputRegistry;
  layouts: LayoutRegistry;
  propTransformers?: PropTransformers;
}): JSX.Element | null {
  // Control reference
  if (element.type === 'control') {
    const controlRef = element as ControlRef;
    return (
      <ConnectedControl
        controlKey={controlRef.key}
        inputs={inputs}
        propTransformers={propTransformers}
      />
    );
  }

  // Layout/Section with nested elements
  if ('elements' in element && Array.isArray(element.elements)) {
    const layoutElement = element as LayoutElement;
    const LayoutComponent = layouts[layoutElement.type];

    const children = layoutElement.elements.map((child, index) => (
      <ElementRenderer
        key={index}
        element={child}
        inputs={inputs}
        layouts={layouts}
        propTransformers={propTransformers}
      />
    ));

    if (!LayoutComponent) {
      // Fallback: render children in a div
      return <div>{children}</div>;
    }

    // Build layout props (exclude internal fields)
    const {
      type: _type,
      elements: _elements,
      ...layoutProps
    } = layoutElement as Record<string, unknown>;

    return createElement(LayoutComponent, layoutProps, ...children);
  }

  return null;
}

// =============================================================================
// Main Component
// =============================================================================

/**
 * Renders an array of schema elements using the provided input and layout registries.
 * Use within a FormProvider context.
 *
 * @example
 * <RenderElements
 *   elements={schema.schema}
 *   inputs={inputRegistry}
 *   layouts={layoutRegistry}
 *   propTransformers={propTransformers}
 * />
 */
export function RenderElements({
  elements,
  inputs,
  layouts,
  propTransformers,
}: RenderElementsProps) {
  return (
    <>
      {elements.map((element, index) => (
        <ElementRenderer
          key={index}
          element={element}
          inputs={inputs}
          layouts={layouts}
          propTransformers={propTransformers}
        />
      ))}
    </>
  );
}
