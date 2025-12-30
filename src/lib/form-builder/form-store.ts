import { createContext, useContext } from 'react';
import { createStore, useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { FormSchema, FormSchemaControl, DefaultValueFn, DerivedStorageKey } from './types';

// =============================================================================
// Types
// =============================================================================

export interface FormStoreOptions {
  /** Key prefix for localStorage persistence. If not provided, no persistence occurs. */
  storageKey?: string;
}

export interface FormState {
  // Schema
  formSchema: FormSchema | null;

  // Values
  values: Record<string, unknown>;

  // Errors (keyed by control key)
  errors: Record<string, string>;

  // External context (passed to effects and deriveProps)
  context: unknown;

  /**
   * Compute what values would be after setValue (including effects) without committing.
   * Used by form router to detect if a form switch is needed before updating state.
   */
  computeSetValue: (key: string, value: unknown) => Record<string, unknown>;

  // Actions
  initialize: (
    schema: FormSchema,
    options?: {
      initialValues?: Record<string, unknown>;
      defaultValues?: Record<string, unknown>;
    }
  ) => void;
  setValue: (key: string, value: unknown) => void;
  setValues: (values: Record<string, unknown>) => void;
  getValue: (key: string) => unknown;
  getValues: () => Record<string, unknown>;
  reset: () => void;
  setError: (key: string, error: string) => void;
  setErrors: (errors: Record<string, string>) => void;
  clearError: (key: string) => void;
  clearErrors: () => void;
  /** Validates all values against their schemas. Returns true if valid, false if errors. */
  validate: () => boolean;
  /** Update the external context */
  setContext: (context: unknown) => void;

  // Derived state
  getDefaultValues: () => Record<string, unknown>;
  getNonTransientValues: () => Record<string, unknown>;
}

// =============================================================================
// Helper Functions
// =============================================================================

/**
 * Check if a group name is explicitly named (not auto-generated)
 * Auto-generated names follow the pattern "group_N"
 */
function isNamedGroup(groupName: string): boolean {
  return !/^group_\d+$/.test(groupName);
}

/**
 * Check if a group has a derived storage key
 */
function isDerivedGroup(groupName: string): boolean {
  return /^derived_\d+$/.test(groupName);
}

/**
 * Get the localStorage key for a control group.
 * For derived groups, computes the key from current values using the deriver function.
 */
function getStorageKeyForGroup(
  storageKey: string,
  groupName: string,
  schema: FormSchema,
  values: Record<string, unknown>
): string {
  const deriver = schema.storageKeyDerivers[groupName];
  if (deriver) {
    // Compute derived storage key from values
    const derivedKey = deriver.compute(values);
    return `${storageKey}:${derivedKey}`;
  }
  // Static storage key
  return `${storageKey}:${groupName}`;
}

/**
 * Load persisted values for a single control group from localStorage.
 */
function loadGroupFromStorage(
  schema: FormSchema,
  storageKey: string,
  groupName: string,
  controlKeys: string[],
  currentValues: Record<string, unknown>
): Record<string, unknown> {
  if (typeof window === 'undefined') return {};

  const persisted: Record<string, unknown> = {};
  const key = getStorageKeyForGroup(storageKey, groupName, schema, currentValues);

  try {
    const stored = localStorage.getItem(key);
    if (stored) {
      const parsed = JSON.parse(stored);
      for (const controlKey of controlKeys) {
        if (controlKey in parsed) {
          persisted[controlKey] = parsed[controlKey];
        }
      }
    }
  } catch {
    // Ignore parsing errors
  }

  return persisted;
}

/**
 * Compute default values for a specific set of controls.
 */
function computeDefaultsForControls(
  schema: FormSchema,
  controlKeys: string[],
  currentValues: Record<string, unknown>,
  context?: unknown
): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  const accumulated = { ...currentValues };

  for (const key of controlKeys) {
    const control = schema.controls[key];
    if (!control) continue;

    // Skip if already in current values
    if (key in currentValues) continue;

    // Compute derived props
    let resolvedProps = control.props ?? {};
    if (control.deriveProps) {
      const derivedProps = control.deriveProps.compute(accumulated, context);
      resolvedProps = { ...resolvedProps, ...derivedProps };
    }

    // Compute default value
    let defaultValue: unknown;
    if (typeof control.defaultValue === 'function') {
      defaultValue = control.defaultValue(accumulated);
    } else {
      defaultValue = control.defaultValue;
    }

    defaults[key] = defaultValue;
    accumulated[key] = defaultValue;
  }

  return defaults;
}

/**
 * Persist values for named control groups to localStorage.
 * For derived groups, computes the storage key from current values.
 */
function persistValues(
  schema: FormSchema,
  storageKey: string,
  values: Record<string, unknown>
): void {
  if (typeof window === 'undefined') return;

  for (const [groupName, controlKeys] of Object.entries(schema.controlGroups)) {
    // Only persist to named groups (including derived groups)
    if (!isNamedGroup(groupName) && !isDerivedGroup(groupName)) continue;

    const key = getStorageKeyForGroup(storageKey, groupName, schema, values);
    const groupValues: Record<string, unknown> = {};

    for (const controlKey of controlKeys) {
      if (controlKey in values) {
        groupValues[controlKey] = values[controlKey];
      }
    }

    try {
      localStorage.setItem(key, JSON.stringify(groupValues));
    } catch {
      // Ignore storage errors (quota exceeded, etc.)
    }
  }
}

/**
 * Find which persistable group a control belongs to (named or derived)
 */
function findPersistableGroupForControl(schema: FormSchema, controlKey: string): string | null {
  for (const [groupName, controlKeys] of Object.entries(schema.controlGroups)) {
    if (
      (isNamedGroup(groupName) || isDerivedGroup(groupName)) &&
      controlKeys.includes(controlKey)
    ) {
      return groupName;
    }
  }
  return null;
}

/**
 * Persist a single control's value if it belongs to a named or derived group
 */
function persistControlValue(
  schema: FormSchema,
  storageKey: string,
  controlKey: string,
  values: Record<string, unknown>
): void {
  if (typeof window === 'undefined') return;

  const groupName = findPersistableGroupForControl(schema, controlKey);
  if (!groupName) return;

  const key = getStorageKeyForGroup(storageKey, groupName, schema, values);
  const controlKeys = schema.controlGroups[groupName];
  const groupValues: Record<string, unknown> = {};

  for (const k of controlKeys) {
    if (k in values) {
      groupValues[k] = values[k];
    }
  }

  try {
    localStorage.setItem(key, JSON.stringify(groupValues));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Resolve a control's schema that may be a function or an object.
 * If the schema is a function, calls it with { props, context }.
 */
function resolveControlSchema(
  schema: FormSchemaControl['schema'],
  props: Record<string, unknown> | undefined,
  context: unknown
): { input?: unknown; output: unknown } {
  if (typeof schema === 'function') {
    return schema({ props: props ?? {}, context });
  }
  return schema;
}

/**
 * Compute default values in control definition order.
 *
 * For each control (in definition order):
 * 1. Compute deriveProps using accumulated values so far
 * 2. Resolve schema using those props
 * 3. Compute default value (static or function) using accumulated values
 * 4. Add to accumulated values before moving to next control
 *
 * This ensures controls that depend on earlier controls (via deriveProps or
 * dynamic defaultValue functions) see the correct resolved values.
 */
function computeDefaultValues(
  schema: FormSchema,
  currentValues: Record<string, unknown> = {},
  context?: unknown
): Record<string, unknown> {
  // Start with current values (e.g., preserved values during reset)
  const accumulated: Record<string, unknown> = { ...currentValues };

  // Process controls in definition order
  for (const key of schema.controlOrder) {
    const control = schema.controls[key];
    if (!control) continue;

    // Skip if we already have a value from currentValues (e.g., excludeFromReset)
    if (key in currentValues) continue;

    // 1. Compute derived props (merging with static props)
    let resolvedProps = control.props ?? {};
    if (control.deriveProps) {
      const derivedProps = control.deriveProps.compute(accumulated, context);
      resolvedProps = { ...resolvedProps, ...derivedProps };
    }

    // 2. Resolve schema using those props (needed for validation)
    // const resolvedSchema = resolveControlSchema(control.schema, resolvedProps, context);

    // 3. Compute default value
    let defaultValue: unknown;
    if (typeof control.defaultValue === 'function') {
      // Dynamic default - pass accumulated values so it can reference earlier controls
      defaultValue = control.defaultValue(accumulated);
    } else {
      defaultValue = control.defaultValue;
    }

    // 4. Add to accumulated values (even if undefined, to mark as processed)
    if (defaultValue !== undefined) {
      accumulated[key] = defaultValue;
    }
  }

  return accumulated;
}

// =============================================================================
// Effects Runner (Chain with Backtracking)
// =============================================================================

/** Maximum times we can backtrack to the same position before giving up */
const MAX_BACKTRACK_PER_POSITION = 3;

/**
 * Find the earliest effect index that watches any of the given keys.
 * Returns -1 if no effect watches any of the keys.
 */
function findEarliestWatchIndex(effects: FormSchema['effects'], keys: Set<string>): number {
  for (let i = 0; i < effects.length; i++) {
    if (effects[i].watch.some((k) => keys.has(k))) {
      return i;
    }
  }
  return -1;
}

/**
 * Find the earliest effect index (before currentIndex) that watches the given key.
 * Returns -1 if no earlier effect watches it.
 */
function findEarlierWatchIndex(
  effects: FormSchema['effects'],
  key: string,
  currentIndex: number
): number {
  for (let i = 0; i < currentIndex; i++) {
    if (effects[i].watch.includes(key)) {
      return i;
    }
  }
  return -1;
}

/**
 * Run effects as a dependency chain with backtracking.
 *
 * Effects form an ordered chain. When a value changes:
 * 1. Find the earliest effect that watches any changed key
 * 2. Run effects in order from that position
 * 3. If an effect sets a value that an earlier effect watches, backtrack
 * 4. Continue until the chain completes without backtracking
 * 5. Return the final values (not committed to state yet)
 *
 * @param schema - The form schema with effects
 * @param initialValues - Starting values
 * @param changedKeys - Keys that triggered the chain (e.g., from setValue)
 * @param context - External context passed to effect handlers
 * @returns Final values after all effects have run
 */
function runEffectChain(
  schema: FormSchema,
  initialValues: Record<string, unknown>,
  changedKeys: Set<string>,
  context?: unknown,
  shouldInterrupt?: (values: Record<string, unknown>) => boolean
): Record<string, unknown> {
  const values = { ...initialValues };
  const effects = schema.effects;

  if (effects.length === 0) return values;

  // Find starting position - earliest effect that watches any changed key
  let currentIndex = findEarliestWatchIndex(effects, changedKeys);
  if (currentIndex === -1) return values;

  // Track backtrack counts per position to prevent infinite loops
  const backtrackCounts = new Map<number, number>();

  while (currentIndex < effects.length) {
    const effect = effects[currentIndex];
    const handler = schema.effectHandlers[effect.id];

    if (handler) {
      // Gather all values the effect might need (watched keys + any others it reads)
      const watchedValues: Record<string, unknown> = {};
      for (const watchKey of effect.watch) {
        watchedValues[watchKey] = values[watchKey];
      }
      // Also include all current values so effect can read any key
      Object.assign(watchedValues, values);

      // Track if this effect wants to jump back
      let jumpBackTo = -1;

      handler(
        watchedValues,
        (key, newValue) => {
          if (values[key] !== newValue) {
            values[key] = newValue;

            // Check if any earlier effect watches this key
            const earlierIndex = findEarlierWatchIndex(effects, key, currentIndex);
            if (earlierIndex !== -1) {
              // Need to backtrack - find the earliest position we need to go to
              if (jumpBackTo === -1 || earlierIndex < jumpBackTo) {
                jumpBackTo = earlierIndex;
              }
            }
          }
        },
        context
      );

      // Check if we should interrupt the effect chain (e.g., form switch needed)
      if (shouldInterrupt?.(values)) {
        return values;
      }

      // Handle backtracking
      if (jumpBackTo !== -1) {
        const count = (backtrackCounts.get(jumpBackTo) ?? 0) + 1;
        backtrackCounts.set(jumpBackTo, count);

        if (count <= MAX_BACKTRACK_PER_POSITION) {
          currentIndex = jumpBackTo;
          continue;
        }
        // Exceeded backtrack limit for this position - continue forward to prevent infinite loop
        console.warn(
          `Effect chain: exceeded backtrack limit (${MAX_BACKTRACK_PER_POSITION}) for position ${jumpBackTo}`
        );
      }
    }

    currentIndex++;
  }

  return values;
}

/**
 * Re-validate values whose deriveProps dependencies have changed.
 *
 * When a control's deriveProps depends on keys that changed, the derived props
 * may have changed (e.g., new max, new step). This function re-runs the input
 * schema on those values to ensure they're still valid.
 *
 * Example: quantity has deriveProps that changes step to 4 when workflow="draft".
 * If current value is 3, the input schema will snap it to 4.
 *
 * If the input schema fails (value is completely invalid), falls back to the
 * control's defaultValue.
 *
 * @param schema - The form schema
 * @param values - Current values (mutated in place)
 * @param changedKeys - Keys that changed (either directly or via effects)
 * @param context - External context
 * @returns Set of keys whose values were changed by re-validation
 */
function revalidateDerivedSchemas(
  schema: FormSchema,
  values: Record<string, unknown>,
  changedKeys: Set<string>,
  context?: unknown
): Set<string> {
  const revalidatedKeys = new Set<string>();

  for (const [key, control] of Object.entries(schema.controls)) {
    // Skip controls without deriveProps
    if (!control.deriveProps) continue;

    // Check if any dependency changed
    const hasChangedDep = control.deriveProps.deps.some((dep) => changedKeys.has(dep));
    if (!hasChangedDep) continue;

    // Skip if no value to validate
    const currentValue = values[key];
    if (currentValue === undefined) continue;

    // Compute derived props
    const derivedProps = control.deriveProps.compute(values, context);
    const mergedProps = { ...control.props, ...derivedProps };

    // Resolve the schema with new props
    const schemaObj =
      typeof control.schema === 'function'
        ? control.schema({ props: mergedProps, context })
        : control.schema;

    // Get the input schema (falls back to output)
    const inputSchemaOrFn = schemaObj.input ?? schemaObj.output;
    const inputSchema =
      typeof inputSchemaOrFn === 'function'
        ? inputSchemaOrFn({ props: mergedProps, context })
        : inputSchemaOrFn;

    if (!inputSchema || typeof inputSchema.safeParse !== 'function') continue;

    // Run input schema to potentially transform the value
    const result = inputSchema.safeParse(currentValue);
    if (result.success) {
      // Value was transformed (e.g., clamped/snapped)
      if (result.data !== currentValue) {
        values[key] = result.data;
        revalidatedKeys.add(key);
      }
    } else {
      // Value is invalid - fall back to defaultValue
      let defaultValue: unknown;
      if (typeof control.defaultValue === 'function') {
        // Dynamic default - pass current values so it can reference other controls
        const resolver = schema.defaultValueResolvers[key];
        defaultValue = resolver ? resolver(values) : undefined;
      } else {
        defaultValue = control.defaultValue;
      }

      if (defaultValue !== undefined && defaultValue !== currentValue) {
        values[key] = defaultValue;
        revalidatedKeys.add(key);
      }
    }
  }

  return revalidatedKeys;
}

/**
 * Run all effects on a set of values for initial store setup.
 * Treats all keys as potentially changed to ensure consistency.
 * Also re-validates values with derived schemas.
 */
function runEffects(
  schema: FormSchema,
  initialValues: Record<string, unknown>,
  context?: unknown
): Record<string, unknown> {
  // For initialization, consider all keys as changed
  const allKeys = new Set<string>(Object.keys(initialValues));
  const values = runEffectChain(schema, initialValues, allKeys, context);

  // Re-validate values with derived schemas
  revalidateDerivedSchemas(schema, values, allKeys, context);

  return values;
}

// =============================================================================
// Store Factory
// =============================================================================

export interface CreateFormStoreOptions extends FormStoreOptions {
  /** Fallback values when nothing else exists (lowest priority) */
  initialValues?: Record<string, unknown>;
  /** Values that override localStorage (highest priority) */
  defaultValues?: Record<string, unknown>;
  /**
   * Called before setValue applies changes. Receives the key, value, and computed new values
   * (after effects). Return `false` to abort the setValue (caller will handle it).
   * Used by form router to intercept changes that would trigger a form switch.
   */
  beforeSetValue?: (
    key: string,
    value: unknown,
    computedValues: Record<string, unknown>
  ) => boolean;
  /**
   * Called after each effect runs during computeSetValue. If returns true, the effect
   * chain is interrupted and computeSetValue returns early with current values.
   * Used by form router to stop effects when a selectorKey changes and form should switch.
   */
  shouldInterruptEffects?: (values: Record<string, unknown>) => boolean;
  /**
   * External context passed to effects and deriveProps.
   * Use this to provide access to fetched data, React context values, etc.
   */
  context?: unknown;
}

/**
 * Compute merged values by processing control groups sequentially.
 *
 * Each group is processed in definition order:
 * 1. Compute defaults for the group's controls using accumulated values
 * 2. Load persisted values for the group (using accumulated values for storage key)
 * 3. Merge: defaults < initialValues < persisted < defaultValues
 * 4. Add to accumulated values and continue to next group
 *
 * This ensures each group can depend on values from previous groups.
 */
function computeMergedValues(
  schema: FormSchema,
  storageKey: string | undefined,
  initialValues?: Record<string, unknown>,
  defaultValues?: Record<string, unknown>,
  context?: unknown
): Record<string, unknown> {
  // Start with initial and default values as the base
  const accumulated: Record<string, unknown> = {
    ...initialValues,
    ...defaultValues,
  };

  // Process groups in definition order
  for (const groupName of schema.controlGroupOrder) {
    const controlKeys = schema.controlGroups[groupName];
    if (!controlKeys?.length) continue;

    // 1. Compute defaults for this group's controls
    const groupDefaults = computeDefaultsForControls(schema, controlKeys, accumulated, context);

    // 2. Load persisted values for this group
    const groupPersisted = storageKey
      ? loadGroupFromStorage(schema, storageKey, groupName, controlKeys, accumulated)
      : {};

    // 3. Merge into accumulated: defaults < initialValues < persisted < defaultValues
    for (const key of controlKeys) {
      // Start with computed default
      let value = groupDefaults[key];

      // Override with initialValues if present
      if (initialValues && key in initialValues) {
        value = initialValues[key];
      }

      // Override with persisted if present
      if (key in groupPersisted) {
        value = groupPersisted[key];
      }

      // Override with defaultValues if present (highest priority)
      if (defaultValues && key in defaultValues) {
        value = defaultValues[key];
      }

      accumulated[key] = value;
    }
  }

  // Also process any controls not in a group (ungrouped controls)
  const groupedKeys = new Set(Object.values(schema.controlGroups).flat());
  const ungroupedKeys = schema.controlOrder.filter((key) => !groupedKeys.has(key));

  if (ungroupedKeys.length > 0) {
    const ungroupedDefaults = computeDefaultsForControls(
      schema,
      ungroupedKeys,
      accumulated,
      context
    );
    for (const key of ungroupedKeys) {
      let value = ungroupedDefaults[key];
      if (initialValues && key in initialValues) value = initialValues[key];
      if (defaultValues && key in defaultValues) value = defaultValues[key];
      accumulated[key] = value;
    }
  }

  return schema.validateInput(accumulated, context);
}

export const createFormStore = (initialSchema?: FormSchema, options?: CreateFormStoreOptions) => {
  const storageKey = options?.storageKey;
  const initialContext = options?.context;

  const mergedValues = initialSchema
    ? computeMergedValues(
        initialSchema,
        storageKey,
        options?.initialValues,
        options?.defaultValues,
        initialContext
      )
    : {};

  // Run effects to ensure consistency (e.g., baseModel compatibility)
  const computedInitialValues = initialSchema
    ? runEffects(initialSchema, mergedValues, initialContext)
    : mergedValues;

  // Persist initial values to localStorage
  if (initialSchema && storageKey) {
    persistValues(initialSchema, storageKey, computedInitialValues);
  }

  return createStore<FormState>((set, get) => ({
    formSchema: initialSchema ?? null,
    values: computedInitialValues,
    errors: {},
    context: initialContext,

    computeSetValue: (key: string, value: unknown) => {
      const { formSchema, values, context } = get();
      let newValues = { ...values, [key]: value };

      // Track which keys changed for effects processing
      const changedKeys = new Set<string>([key]);

      // Run onChange handler if exists
      if (formSchema?.onChangeHandlers[key]) {
        const handler = formSchema.onChangeHandlers[key];
        handler(value, {
          set: (k, v) => {
            if (newValues[k] !== v) {
              newValues[k] = v;
              changedKeys.add(k);
            }
          },
          get: (k) => newValues[k],
        });
      }

      // Run effect chain with backtracking, passing context
      // Pass shouldInterruptEffects to stop the chain when a form switch is needed
      if (formSchema) {
        newValues = runEffectChain(
          formSchema,
          newValues,
          changedKeys,
          context,
          options?.shouldInterruptEffects
        );

        // If effects were interrupted, skip revalidation - form is switching
        if (options?.shouldInterruptEffects?.(newValues)) {
          return newValues;
        }

        // Re-validate values whose deriveProps dependencies changed
        // This handles cases like step changing and value needing to snap
        const revalidatedKeys = revalidateDerivedSchemas(
          formSchema,
          newValues,
          changedKeys,
          context
        );

        // If revalidation changed values, run effects again (they may depend on those values)
        // and revalidate again (cascading schema changes)
        if (revalidatedKeys.size > 0) {
          // Add revalidated keys to changed set
          for (const k of revalidatedKeys) changedKeys.add(k);

          // Run effects again for revalidated keys
          newValues = runEffectChain(
            formSchema,
            newValues,
            revalidatedKeys,
            context,
            options?.shouldInterruptEffects
          );

          // One more revalidation pass for any cascading changes
          revalidateDerivedSchemas(formSchema, newValues, revalidatedKeys, context);
        }
      }

      return newValues;
    },

    initialize: (
      schema: FormSchema,
      opts?: {
        initialValues?: Record<string, unknown>;
        defaultValues?: Record<string, unknown>;
      }
    ) => {
      const { context } = get();
      const mergedValues = computeMergedValues(
        schema,
        storageKey,
        opts?.initialValues,
        opts?.defaultValues,
        context
      );

      // Run all effects to ensure consistency (e.g., baseModel compatibility)
      const finalValues = runEffects(schema, mergedValues, context);

      set({ formSchema: schema, values: finalValues, errors: {} });

      // Persist merged values to localStorage
      if (storageKey) {
        persistValues(schema, storageKey, finalValues);
      }
    },

    setValue: (key: string, value: unknown) => {
      const { formSchema, computeSetValue } = get();

      // Compute new values (including onChange handlers and effects)
      const newValues = computeSetValue(key, value);

      // Call beforeSetValue callback if provided - allows form router to intercept
      // changes that would trigger a form switch
      if (options?.beforeSetValue) {
        const shouldContinue = options.beforeSetValue(key, value, newValues);
        if (!shouldContinue) {
          return; // Caller will handle the change (e.g., form router switching forms)
        }
      }

      // Single state update with all changes
      set({ values: newValues });

      // Persist to localStorage
      if (formSchema && storageKey) {
        persistValues(formSchema, storageKey, newValues);
      }
    },

    setValues: (newValues: Record<string, unknown>) => {
      const { formSchema } = get();
      set((state) => {
        const mergedValues = { ...state.values, ...newValues };
        // Persist all changed values
        if (formSchema && storageKey) {
          persistValues(formSchema, storageKey, mergedValues);
        }
        return { values: mergedValues };
      });
    },

    getValue: (key: string) => {
      return get().values[key];
    },

    getValues: () => {
      return get().values;
    },

    reset: () => {
      const { formSchema, values: currentValues, context } = get();
      if (formSchema) {
        // First, determine which values to keep (excludeFromReset)
        const preservedValues: Record<string, unknown> = {};
        for (const [key, control] of Object.entries(formSchema.controls)) {
          if (control.excludeFromReset && key in currentValues) {
            preservedValues[key] = currentValues[key];
          }
        }

        // Compute defaults with preserved values as context (for dynamic defaults)
        // Controls are processed in definition order for proper cascading
        const defaultValues = computeDefaultValues(formSchema, preservedValues, context);

        // Merge: preserved values override defaults
        const newValues = { ...defaultValues, ...preservedValues };

        set({ values: newValues, errors: {} });

        // Persist values for named groups
        if (storageKey) {
          persistValues(formSchema, storageKey, newValues);
        }
      } else {
        set({ values: {}, errors: {} });
      }
    },

    setError: (key: string, error: string) => {
      set((state) => ({ errors: { ...state.errors, [key]: error } }));
    },

    setErrors: (errors: Record<string, string>) => {
      set({ errors });
    },

    clearError: (key: string) => {
      set((state) => {
        const { [key]: _, ...rest } = state.errors;
        return { errors: rest };
      });
    },

    clearErrors: () => {
      set({ errors: {} });
    },

    validate: () => {
      const { formSchema, values } = get();
      if (!formSchema) return true;

      const result = formSchema.validateOutput(values);
      if (result.success) {
        set({ errors: {} });
        return true;
      } else {
        set({ errors: result.errors });
        return false;
      }
    },

    setContext: (newContext: unknown) => {
      const { formSchema, values } = get();

      if (!formSchema) {
        set({ context: newContext });
        return;
      }

      // When context changes, re-validate all controls with deriveProps
      // since they may depend on context values (e.g., user limits)
      const newValues = { ...values };

      // Collect all keys that have deriveProps (they might depend on context)
      const keysWithDeriveProps = new Set<string>();
      for (const [key, control] of Object.entries(formSchema.controls)) {
        if (control.deriveProps) {
          keysWithDeriveProps.add(key);
        }
      }

      // Re-validate those controls with the new context
      if (keysWithDeriveProps.size > 0) {
        revalidateDerivedSchemas(formSchema, newValues, keysWithDeriveProps, newContext);
      }

      set({ context: newContext, values: newValues });

      // Persist updated values
      if (storageKey) {
        persistValues(formSchema, storageKey, newValues);
      }
    },

    getDefaultValues: () => {
      const { formSchema, values: currentValues, context } = get();
      if (!formSchema) return {};
      return computeDefaultValues(formSchema, currentValues, context);
    },

    getNonTransientValues: () => {
      const { formSchema, values } = get();
      if (!formSchema) return values;

      const result: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(values)) {
        const control = formSchema.controls[key];
        if (control && !control.transient) {
          result[key] = value;
        }
      }
      return result;
    },
  }));
};

// =============================================================================
// Context
// =============================================================================

export type FormStore = ReturnType<typeof createFormStore>;

export const FormStoreContext = createContext<FormStore | null>(null);

// =============================================================================
// Hooks
// =============================================================================

export function useFormStore<T>(selector: (state: FormState) => T): T {
  const store = useContext(FormStoreContext);
  if (!store) {
    throw new Error('useFormStore must be used within a FormProvider');
  }
  return useStore(store, selector);
}

export function useFormValue<T = unknown>(key: string): T {
  return useFormStore((state) => state.values[key] as T);
}

export function useFormValues(): Record<string, unknown> {
  return useFormStore((state) => state.values);
}

/**
 * Subscribe to specific value keys only. Only re-renders when those specific values change.
 * Uses shallow comparison on the resulting object.
 */
export function useFormValuesByKeys(keys: string[]): Record<string, unknown> {
  const store = useContext(FormStoreContext);
  if (!store) {
    throw new Error('useFormValuesByKeys must be used within a FormProvider');
  }
  return useStore(
    store,
    useShallow((state) => {
      const result: Record<string, unknown> = {};
      for (const key of keys) {
        result[key] = state.values[key];
      }
      return result;
    })
  );
}

export function useFormActions() {
  const store = useContext(FormStoreContext);
  if (!store) {
    throw new Error('useFormActions must be used within a FormProvider');
  }

  return useStore(
    store,
    useShallow((state) => ({
      setValue: state.setValue,
      setValues: state.setValues,
      reset: state.reset,
      setError: state.setError,
      setErrors: state.setErrors,
      clearError: state.clearError,
      clearErrors: state.clearErrors,
      validate: state.validate,
      setContext: state.setContext,
    }))
  );
}

export function useFormSchema(): FormSchema | null {
  return useFormStore((state) => state.formSchema);
}

export function useFormContext<TContext = unknown>(): TContext {
  return useFormStore((state) => state.context as TContext);
}

export function useFormError(key: string): string | undefined {
  return useFormStore((state) => state.errors[key]);
}

export function useFormErrors(): Record<string, string> {
  return useFormStore((state) => state.errors);
}

/**
 * Returns the form store for imperative access outside of React rendering.
 * Use this for form submission handlers where you need to get values and validate.
 *
 * @example
 * const store = useFormStoreApi();
 *
 * const handleSubmit = () => {
 *   const isValid = store.getState().validate();
 *   if (!isValid) return;
 *
 *   const values = store.getState().getValues();
 *   // submit values...
 * };
 */
export function useFormStoreApi(): FormStore {
  const store = useContext(FormStoreContext);
  if (!store) {
    throw new Error('useFormStoreApi must be used within a FormProvider');
  }
  return store;
}
