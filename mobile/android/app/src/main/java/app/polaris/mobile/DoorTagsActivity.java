package app.polaris.mobile;

import android.net.Uri;
import android.nfc.NdefMessage;
import android.nfc.NdefRecord;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.nfc.tech.Ndef;
import android.nfc.tech.NdefFormatable;
import android.os.Bundle;
import android.widget.Button;
import android.widget.Toast;
import java.util.List;

/**
 * "Write a tag for this door": the tag holds a `polaris://places/action` link, so touching it with a phone that has
 * Polaris asks to open that door, then for the phone's lock.
 */
public final class DoorTagsActivity extends ControlPickerActivity {
    private NfcAdapter nfc;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        nfc = NfcAdapter.getDefaultAdapter(this);
        open(R.string.tags_title);
    }

    @Override
    void show(List<Controls.Control> controls) {
        if (nfc == null || !nfc.isEnabled()) {
            say(getString(R.string.tags_no_nfc));
            return;
        }
        int doors = 0;
        for (Controls.Control control : controls) {
            String entry = control.entry();
            if (entry == null) continue;
            doors++;
            Button pick = new Button(this, null, 0, R.style.Widget_Polaris_Button_Ghost);
            pick.setText(getString(R.string.tags_write, control.name));
            pick.setTextColor(getColor(R.color.foreground));
            pick.setOnClickListener(view -> write(control.name, Controls.doorLink(control.id, entry)));
            list.addView(pick);
        }
        if (doors == 0) say(getString(R.string.door_none));
    }

    private void write(String name, String link) {
        say(getString(R.string.tags_hold, name));
        NdefMessage message = new NdefMessage(NdefRecord.createUri(Uri.parse(link)));
        nfc.enableReaderMode(this, tag -> {
            boolean done = put(tag, message);
            runOnUiThread(() -> {
                nfc.disableReaderMode(this);
                String said = getString(done ? R.string.tags_done : R.string.tags_failed);
                say(said);
                Toast.makeText(this, said, Toast.LENGTH_LONG).show();
            });
        }, NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B | NfcAdapter.FLAG_READER_NFC_F
                | NfcAdapter.FLAG_READER_NFC_V, null);
    }

    private static boolean put(Tag tag, NdefMessage message) {
        try {
            Ndef ndef = Ndef.get(tag);
            if (ndef != null) {
                try (Ndef open = ndef) {
                    open.connect();
                    open.writeNdefMessage(message);
                    return true;
                }
            }
            NdefFormatable blank = NdefFormatable.get(tag);
            if (blank == null) return false;
            try (NdefFormatable open = blank) {
                open.connect();
                open.format(message);
                return true;
            }
        } catch (Exception failed) {
            return false;
        }
    }

    @Override
    protected void onPause() {
        if (nfc != null) nfc.disableReaderMode(this);
        super.onPause();
    }
}
