import { useUiSheetMotion, UiSheetModal, UiSheetSurface, UiSheetBackdrop } from './UiSheet';
import { Ionicons } from '@expo/vector-icons';
import { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ClubRole } from '../lib/clubs';
import { getClubHomeActions, type ClubHomeAction } from '../lib/club-home';
import { NovoriColors } from '../constants/novori-theme';
import { useNovoriTheme } from '../context/theme-context';
type Props = {
    visible: boolean;
    clubName: string;
    role: ClubRole | null;
    canViewMembers: boolean;
    hasRules: boolean;
    busy: boolean;
    onAction: (action: ClubHomeAction) => void;
    onDismiss: () => void;
    notificationsEnabled?: boolean;
    globalNotificationsEnabled?: boolean;
    notificationsBusy?: boolean;
};
type MenuAction = Exclude<ClubHomeAction, 'members'>;
const menuOrder: readonly MenuAction[] = [
    'discussions', 'announce', 'rules', 'manage', 'edit', 'guide', 'notifications', 'notification_settings', 'leave',
];

const actionDetails: Record<MenuAction, {
    label: string;
    icon: keyof typeof Ionicons.glyphMap;
}> = {
    edit: { label: 'Edit club', icon: 'create-outline' }, rules: { label: 'Club rules', icon: 'reader-outline' },
    manage: { label: 'Manage members & invitations', icon: 'shield-checkmark-outline' },
    discussions: { label: 'Discussions & polls', icon: 'chatbubbles-outline' },
    announce: { label: 'Create announcement', icon: 'megaphone-outline' },
    leave: { label: 'Leave club', icon: 'exit-outline' },
    guide: { label: 'Club guide', icon: 'help-circle-outline' },
    notifications: { label: 'Mute club notifications', icon: 'notifications-off-outline' },
    notification_settings: { label: 'Notification settings', icon: 'settings-outline' },
};
export default function ClubOptionsSheet({ visible, clubName, role, canViewMembers, hasRules, busy, notificationsEnabled = true, globalNotificationsEnabled, notificationsBusy = false, onAction, onDismiss }: Props) {
    const { colors } = useNovoriTheme();
    const insets = useSafeAreaInsets();
    const styles = useMemo(() => createStyles(colors), [colors]);
    const motion = useUiSheetMotion({ visible, busy: busy, onDismiss: onDismiss });
    const closeSmoothly = motion.close;
    const allowed = getClubHomeActions(role, canViewMembers, hasRules);
    const actions = menuOrder.filter(action => allowed.includes(action));
    const notificationsNotice = globalNotificationsEnabled === false ? 'Club notifications are off in Settings.' : undefined;
    // Match Novori's existing fade, slide, and drag dismissal behavior.
    return (<UiSheetModal visible={visible} transparent animationType="none" onRequestClose={() => closeSmoothly()} motion={motion}>
      <Pressable style={styles.backdrop} onPress={() => closeSmoothly()}>
        <UiSheetBackdrop pointerEvents="none" style={[styles.backdropVisual, {}]} motion={motion}/>
        <UiSheetSurface accessibilityViewIsModal style={[styles.sheet, { paddingBottom: Math.max(18, insets.bottom + 12) }]} motion={motion}>
          <Pressable onPress={(event) => event.stopPropagation()}>
            <View style={styles.handle}/>
            <Text style={styles.title} accessibilityRole="header">{clubName}</Text>
            <Text style={styles.period}>Club options</Text>
            <ScrollView style={styles.actionList} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            {actions.map(action => {
                const label = action === 'notifications' && !notificationsEnabled ? 'Unmute club notifications' : actionDetails[action].label;
                const note = action === 'notifications' ? notificationsNotice : undefined;
                return <Pressable key={action} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={note}
                  disabled={(busy && action === 'leave') || (notificationsBusy && (action === 'notifications' || action === 'guide'))}
                  onPress={() => closeSmoothly(() => onAction(action))} style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
                    <View style={styles.actionIcon}><Ionicons name={action === 'notifications' && !notificationsEnabled ? 'notifications-outline' : actionDetails[action].icon} size={20} color={action === 'leave' ? colors.danger : colors.gold}/></View>
                    <View style={styles.actionCopy}>
                      <Text style={[styles.actionText, action === 'leave' && { color: colors.danger }]}>{label}</Text>
                      {note ? <Text style={styles.actionNote}>{note}</Text> : null}
                    </View>
                    <Ionicons name="chevron-forward" size={16} color={colors.mutedText}/>
                </Pressable>;
            })}
            </ScrollView>

            <Pressable accessibilityRole="button" accessibilityLabel="Close club options" onPress={() => closeSmoothly()} style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}><Text style={styles.cancelText}>Cancel</Text></Pressable>
          </Pressable>
        </UiSheetSurface>
      </Pressable>
    </UiSheetModal>);
}
function createStyles(colors: NovoriColors) {
    return StyleSheet.create({
        backdrop: { flex: 1, justifyContent: 'flex-end' },
        backdropVisual: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.48)' },
        sheet: { width: '100%', backgroundColor: colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 18, paddingTop: 10, overflow: 'hidden' },
        handle: { width: 42, height: 4, borderRadius: 2, backgroundColor: colors.border, alignSelf: 'center', marginBottom: 13 },
        title: { color: colors.text, fontFamily: 'PlayfairDisplay_600SemiBold', fontSize: 21, textAlign: 'center' },
        period: { color: colors.mutedText, fontFamily: 'Inter_400Regular', fontSize: 12, textAlign: 'center', marginTop: 4, marginBottom: 14 },
        actionList: { maxHeight: 340, flexGrow: 0 },
        action: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 46, paddingHorizontal: 12, paddingVertical: 6,
            backgroundColor: colors.elevated, borderRadius: 12, marginBottom: 5, borderWidth: 1, borderColor: colors.border },
        actionIcon: { width: 28, alignItems: 'center' }, actionCopy: { flex: 1, gap: 2 },
        actionText: { color: colors.text, fontFamily: 'Inter_600SemiBold', fontSize: 13 },
        actionNote: { color: colors.mutedText, fontFamily: 'Inter_400Regular', fontSize: 11 },

        cancel: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
        cancelText: { color: colors.secondaryText, fontFamily: 'Inter_600SemiBold', fontSize: 12 },
        pressed: { opacity: 0.76 },
    });
}
