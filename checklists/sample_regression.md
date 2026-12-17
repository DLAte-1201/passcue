# Sample regression pass: menus, save data, input, audio, display

Format: one case per `##` heading written as `ID | title | watch N`.
`watch N` is optional. It is the number of seconds the result has to be watched before a
Pass or Fail counts as observed. Cases without it use the server default (3 seconds).
The lines under a heading are the steps.

## MENU-01 | Title screen reaches main menu | watch 3
1. Start the build from a cold boot.
2. Press any button on the title screen.
3. Main menu appears with New Game, Continue, Options, Quit.

## MENU-02 | Menu cursor wraps at top and bottom | watch 4
1. On the main menu hold Down until the cursor passes the last entry.
2. Cursor returns to the first entry without skipping one.
3. Repeat upward.

## MENU-03 | Options menu opens and closes without losing focus | watch 3
1. Open Options, then press Back.
2. Cursor is on Options again, not on the first entry.

## MENU-04 | Quit confirmation defaults to No | watch 3
1. Choose Quit.
2. Dialog opens with No highlighted.
3. Back closes the dialog.

## MENU-05 | Credits scroll to the end and return | watch 12
1. Open Credits from the main menu.
2. Let the credits run to the last line.
3. Game returns to the main menu on its own. No clipped or overlapping lines.

## SAVE-01 | New game creates a save in slot 1 | watch 3
1. Start a New Game with all slots empty.
2. Reach the first checkpoint.
3. Return to the title. Slot 1 shows play time and location.

## SAVE-02 | Manual save overwrites after confirmation | watch 4
1. Save into an occupied slot.
2. Overwrite prompt appears. Confirm.
3. Slot timestamp and play time change.

## SAVE-03 | Load restores position, health and inventory | watch 6
1. Note position, health and three inventory items. Save.
2. Change all three, then load the save.
3. Position, health and the three items match the note.

## SAVE-04 | Autosave icon appears and disappears | watch 5
1. Cross an autosave trigger.
2. Icon shows in the corner and is gone within a few seconds.
3. No hitch longer than one frame while it shows.

## SAVE-05 | Corrupt save is reported, not loaded | watch 4
1. Replace slot 2 with the truncated test file.
2. Open the Load menu.
3. Slot 2 is marked as damaged. Other slots still load.

## SAVE-06 | Delete save asks twice and removes only that slot | watch 4
1. Delete slot 3.
2. Two confirmations are asked.
3. Slots 1 and 2 are unchanged.

## INPUT-01 | Keyboard rebinding is saved and applied | watch 5
1. Rebind Jump to another key.
2. Leave Options and jump with the new key.
3. Restart the build. The binding is kept.

## INPUT-02 | Duplicate binding is refused or swapped | watch 4
1. Bind Interact to the key already used by Jump.
2. Game either refuses or swaps the two. No action is left unbound.

## INPUT-03 | Controller hot-plug switches button prompts | watch 6
1. Start on keyboard. Plug in a controller and press a button.
2. On-screen prompts change to controller glyphs.
3. Press a key. Prompts change back.

## INPUT-04 | Controller disconnect pauses the game | watch 4
1. During play, unplug the controller.
2. Game pauses and shows the reconnect message.
3. Reconnect. Play resumes from the pause menu.

## INPUT-05 | Dead zone slider changes stick response | watch 8
1. Set the dead zone to maximum. A small stick tilt does not move the character.
2. Set it to minimum. The same tilt moves the character.

## INPUT-06 | Mouse sensitivity and invert Y apply at once | watch 6
1. Change sensitivity, then turn the camera.
2. Turn on invert Y, then move the mouse up. Camera looks down.

## AUDIO-01 | Master volume at 0 silences everything | watch 3
1. Set Master to 0.
2. No music, effects or voice in menus or in play.

## AUDIO-02 | Music and effects sliders are independent | watch 6
1. Music 0, Effects 100. Footsteps are heard, music is not.
2. Music 100, Effects 0. The opposite.

## AUDIO-03 | Subtitles match voice lines and timing | watch 10
1. Turn subtitles on and start the intro scene.
2. Each line appears with its voice line and clears before the next.
3. No line runs off the screen.

## AUDIO-04 | Output device change does not need a restart | watch 5
1. Switch from speakers to headphones in Options.
2. Sound moves to the new device within a second. No crackle.

## VIDEO-01 | Resolution change keeps the UI inside the screen | watch 8
1. Change from 1920x1080 to 1280x720 and confirm.
2. HUD corners, minimap and menus are fully visible.
3. Let the 15 second revert timer run out once. The old resolution comes back.

## VIDEO-02 | Fullscreen, borderless and windowed all work | watch 8
1. Cycle the three display modes.
2. No black frame longer than a second. Mouse stays inside in fullscreen.

## VIDEO-03 | VSync and frame cap take effect | watch 6
1. Turn VSync off and set the cap to 30. Counter reads about 30.
2. Set the cap to 60. Counter reads about 60.

## VIDEO-04 | Alt-Tab and return keeps image and sound | watch 6
1. During play press Alt-Tab, wait five seconds, return.
2. Picture is back within two seconds. Sound continues. Game is paused if the option says so.
