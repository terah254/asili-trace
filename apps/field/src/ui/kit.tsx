import { createContext, useContext, type ReactNode } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import type { ApiClient } from '../core/api';
import { CaptureError } from '../core/capture';
import { FieldRecords, RecordError } from '../core/records';
import type { SyncEngine } from '../core/sync';
import type { Language, MessageKey } from '../i18n';

export type Route =
  | { name: 'home' }
  | { name: 'farmers' }
  | { name: 'farmer'; id: string }
  | { name: 'register' }
  | { name: 'map'; farmerId: string }
  | { name: 'delivery'; farmerId: string }
  | { name: 'problems' };

export interface AppContextValue {
  readonly records: FieldRecords;
  readonly engine: SyncEngine;
  readonly client: ApiClient;
  readonly language: Language;
  readonly t: (key: MessageKey, values?: Record<string, string | number>) => string;
  readonly go: (route: Route) => void;
  /** Call after saving something, so it's sent as soon as there's a connection. */
  readonly saved: () => void;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp must be used inside AppContext');
  return value;
}

/** A message the clerk can act on, without technical details. */
export function errorMessage(t: AppContextValue['t'], error: unknown): string {
  if (error instanceof RecordError || error instanceof CaptureError) {
    return t(`error_${error.code}` as MessageKey);
  }
  // Validation errors from the shared schemas. Checked by shape, so the app needn't depend on Zod.
  if (error instanceof Error && error.name === 'ZodError' && 'issues' in error) {
    const issues = error.issues as readonly { path: readonly PropertyKey[] }[];
    const fields = [...new Set(issues.map((issue) => issue.path.map(String).join('.')))];
    return `${t('error_invalid')} (${fields.join(', ')})`;
  }
  return t('error_unexpected');
}

export function Screen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <ScrollView contentContainerStyle={styles.screen} keyboardShouldPersistTaps="handled">
      <Text style={styles.title} accessibilityRole="header">
        {title}
      </Text>
      {children}
    </ScrollView>
  );
}

export function Body({ children, tone }: { children: ReactNode; tone?: 'muted' | 'error' }) {
  return (
    <Text style={[styles.body, tone === 'muted' && styles.muted, tone === 'error' && styles.error]}>
      {children}
    </Text>
  );
}

export function Button({
  label,
  onPress,
  kind = 'primary',
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        kind === 'secondary' && styles.secondary,
        kind === 'danger' && styles.danger,
        (pressed || disabled) && styles.dimmed,
      ]}
    >
      <Text style={[styles.buttonText, kind === 'secondary' && styles.secondaryText]}>{label}</Text>
    </Pressable>
  );
}

export function Field({ label, ...input }: { label: string } & TextInputProps) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput style={styles.input} autoCorrect={false} accessibilityLabel={label} {...input} />
    </View>
  );
}

export function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T | null;
  onChange: (value: T) => void;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.choices} accessibilityRole="radiogroup">
        {options.map((option) => (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: option.value === value }}
            onPress={() => onChange(option.value)}
            style={[styles.choice, option.value === value && styles.chosen]}
          >
            <Text style={option.value === value ? styles.chosenText : styles.body}>
              {option.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export function Checkbox({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      onPress={() => onChange(!checked)}
      style={styles.checkboxRow}
    >
      <View style={[styles.checkbox, checked && styles.checked]}>
        {checked ? <Text style={styles.chosenText}>✓</Text> : null}
      </View>
      <Text style={[styles.body, styles.checkboxLabel]}>{label}</Text>
    </Pressable>
  );
}

export function Card({ children, onPress }: { children: ReactNode; onPress?: () => void }) {
  return onPress ? (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.card}>
      {children}
    </Pressable>
  ) : (
    <View style={styles.card}>{children}</View>
  );
}

const GREEN = '#2f6b3b';

export const styles = StyleSheet.create({
  screen: { padding: 16, gap: 12 },
  title: { fontSize: 22, fontWeight: '700', color: '#1b1b1b' },
  body: { fontSize: 16, color: '#1b1b1b' },
  muted: { color: '#5c5c5c' },
  error: { color: '#a1261b' },
  button: { backgroundColor: GREEN, borderRadius: 8, paddingVertical: 14, alignItems: 'center' },
  secondary: { backgroundColor: '#fff', borderWidth: 1, borderColor: GREEN },
  danger: { backgroundColor: '#a1261b' },
  dimmed: { opacity: 0.6 },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '600' },
  secondaryText: { color: GREEN },
  field: { gap: 6 },
  label: { fontSize: 14, fontWeight: '600', color: '#3a3a3a' },
  input: {
    borderWidth: 1,
    borderColor: '#9a9a9a',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    backgroundColor: '#fff',
  },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choice: {
    borderWidth: 1,
    borderColor: '#9a9a9a',
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  chosen: { backgroundColor: GREEN, borderColor: GREEN },
  chosenText: { color: '#fff', fontSize: 16 },
  checkboxRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  checkbox: {
    width: 26,
    height: 26,
    borderWidth: 2,
    borderColor: GREEN,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checked: { backgroundColor: GREEN },
  checkboxLabel: { flex: 1 },
  card: { borderWidth: 1, borderColor: '#d4d4d4', borderRadius: 8, padding: 12, gap: 4 },
  banner: { borderRadius: 8, padding: 12, gap: 6 },
  bannerOnline: { backgroundColor: '#e6f2e8' },
  bannerOffline: { backgroundColor: '#fff3d6' },
});
