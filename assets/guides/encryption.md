---
title: "File Encryption"
audience: both
summary: "Password-based AES-256-GCM encryption and decryption for text files."
---

# File Encryption

persephone can encrypt and decrypt text files using a password. Encrypted files are saved with AES-256-GCM encryption and can only be opened with the correct password.

## Encrypting a File

1. Open a text file (or create a new one)
2. Right-click the tab and select **Encrypt**
3. Enter a password and confirm it
4. Click **Encrypt**

The content in the editor is now encrypted and the tab is modified. The file does not change until you save.

## Opening an Encrypted File

A file that was previously encrypted opens read-only, showing its encrypted text, with a closed lock
(🔒) on its tab. To read or edit it:

1. Click the lock on the tab, or right-click the tab and select **Decrypt**
2. Enter the password
3. Click **Decrypt**

If the password is correct, the file content is decrypted and displayed in the editor. The lock icon on the tab indicates the file is encrypted but currently decrypted for editing.

If it does not unlock, the file is not changed and a message says why: the password is wrong or the text was changed or cut
off, the text is damaged (no password can open it), or a newer Persephone encrypted it (update to open it).

## Changing the Password

1. Right-click the tab of a decrypted file
2. Select **Change Password**
3. Enter the new password and confirm it
4. Click **Change Password**

The document stays unlocked. The file keeps the old password until you save.

## Locking again

Click the open lock (🔓) on the tab. Unsaved edits stay in the locked text. Save writes it.

## Removing Encryption

To permanently remove encryption from a file:

1. Open and decrypt the file with its password
2. Right-click the tab
3. Select **Make Unencrypted**

The document becomes plain text. The file stays encrypted until you save.

## Saving and copies

Save and Save As of an unlocked document write encrypted text (UTF-8). Use **Make Unencrypted** for a
plain copy. After a restart an unsaved encrypted document opens locked; unlock it to see your edits.
If the file changed on disk, saving asks first. **Compare** opens the disk version unlocked with the same
password, so its draft is encrypted too.
View settings of an encrypted file (columns, filters, word wrap and the like) are not kept over a
restart.

## A file that rejects its new password

Persephone 5.0.25 and earlier could encrypt a file twice on **Change Password**, with the new password
inside and the old one outside. To rescue such a file:

1. Unlock it with the **old** password. The text shown begins with `ENC-`.
2. Right-click the tab and select **Make Unencrypted**. The document is now locked again, in memory only.
3. Unlock it with the **new** password.
4. Save.

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Enter` | Submit password |
| `Escape` | Cancel and close the encryption panel |

## File format

An encrypted file is text: a version prefix and Base64 data. The whole content is encrypted as one block with AES-256-GCM, and
the key comes from your password with PBKDF2 (SHA-256).

| | `ENC-v001` | `ENC-v002` |
|---|---|---|
| Written by | 5.0.25 and earlier | 5.0.26 and later |
| Key rounds | 100,000 | 600,000 |
| Salt | one fixed, public value for every file | 16 random bytes, new at every save |

Persephone opens both and writes only `ENC-v002`. A file changes format when you save it after unlocking it. Opening,
unlocking and locking do not change it.
A bookmarks or board variables file is saved by Persephone when you change a bookmark or a variable.

Because of the fixed salt, someone who has `ENC-v001` files can test one list of guessed passwords against all of them at once.
To move an important file, unlock it and save it (`Ctrl+S`). Copies, backups and version history made earlier keep the old format.

## Older versions of Persephone

Persephone 5.0.25 and earlier cannot open `ENC-v002`: unlocking shows **Unsupported encryption version** and the file stays as
it is. Update every computer that uses a file before you save it here. Until then, do not press `Ctrl+S` on it in the old version
(it can damage a short file), and do not keep it unlocked there while you change it here (a save there writes the old text back).

## Important Notes

- **Remember your password** — there is no way to recover content if you forget it
- **Encryption is per-file** — each file has its own password
- Encryption is only available for text-based files, not PDF or images
- The encrypted content is stored as Base64 text, so the file remains a valid text file
