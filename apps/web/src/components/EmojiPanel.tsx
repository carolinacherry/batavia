import { EmojiPicker } from "frimousse";
import styles from "./emoji-panel.module.css";

/**
 * Every emoji, with search, categories and skin tones (frimousse). The data is served by the app itself
 * (public/emojibase), so opening the picker never calls a third party.
 */
export function EmojiPanel({ onPick }: { onPick: (emoji: string) => void }) {
  return (
    <EmojiPicker.Root className={styles.root} emojibaseUrl="/emojibase" columns={9} onEmojiSelect={e => onPick(e.emoji)}>
      <div className={styles.top}>
        <EmojiPicker.Search className={styles.search} placeholder="Search emoji" autoFocus aria-label="Search emoji" />
        <EmojiPicker.SkinToneSelector className={styles.tone} title="Skin tone" aria-label="Change skin tone" />
      </div>
      <EmojiPicker.Viewport className={styles.viewport}>
        <EmojiPicker.Loading className={styles.note}>Loading</EmojiPicker.Loading>
        <EmojiPicker.Empty className={styles.note}>No emoji found</EmojiPicker.Empty>
        <EmojiPicker.List className={styles.list} components={{
          CategoryHeader: ({ category, ...props }) => <div {...props} className={styles.category}>{category.label}</div>,
          Row: ({ children, ...props }) => <div {...props} className={styles.row}>{children}</div>,
          Emoji: ({ emoji, ...props }) => <button {...props} className={styles.emoji} data-active={emoji.isActive || undefined}>{emoji.emoji}</button>,
        }} />
      </EmojiPicker.Viewport>
      <EmojiPicker.ActiveEmoji>
        {({ emoji }) => <div className={styles.foot}>{emoji ? <><span className={styles.big}>{emoji.emoji}</span><span className={styles.label}>{emoji.label}</span></> : <span className={styles.label}>Pick an emoji</span>}</div>}
      </EmojiPicker.ActiveEmoji>
    </EmojiPicker.Root>
  );
}
