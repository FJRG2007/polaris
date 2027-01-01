package app.polaris.wear

import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.WearableListenerService

/**
 * A one-use code from the phone app beside this watch (same package, same signature - the Data Layer delivers to
 * nothing else). The watch claims it and gets a key of its own; the phone's session never comes here.
 */
class PairListener : WearableListenerService() {
    override fun onMessageReceived(event: MessageEvent) {
        if (event.path != "/polaris/pair" || Store.api(this) != null) return
        val parts = String(event.data).split("\n")
        if (parts.size != 2 || parts[1].length > 256) return
        val origin = serverOrigin(parts[0]) ?: return
        runCatching { Store.claim(this, origin, parts[1], 2000) { false } }
    }
}
