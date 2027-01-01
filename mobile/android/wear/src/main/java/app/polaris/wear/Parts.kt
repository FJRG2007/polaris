package app.polaris.wear

import android.app.Activity
import android.app.RemoteInput
import android.content.Context
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.ScalingLazyListScope
import androidx.wear.compose.material.Chip
import androidx.wear.compose.material.ChipDefaults
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Text
import androidx.wear.input.RemoteInputIntentHelper

/** A screen's list: round edges, centered, one thumb. */
@Composable
fun Screen(content: ScalingLazyListScope.() -> Unit) {
    ScalingLazyColumn(
        modifier = Modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
        content = content
    )
}

@Composable
fun Line(text: String, faint: Boolean = false, error: Boolean = false) {
    Text(
        text,
        modifier = Modifier.fillMaxWidth(),
        textAlign = TextAlign.Center,
        color = when {
            error -> MaterialTheme.colors.error
            faint -> MaterialTheme.colors.onSurfaceVariant
            else -> MaterialTheme.colors.onBackground
        },
        style = if (faint) MaterialTheme.typography.caption2 else MaterialTheme.typography.body2
    )
}

@Composable
fun Action(label: String, second: String? = null, primary: Boolean = false, enabled: Boolean = true, press: () -> Unit) {
    val under: (@Composable RowScope.() -> Unit)? = if (second == null) null else {
        { Text(second, maxLines = 2) }
    }
    Chip(
        modifier = Modifier.fillMaxWidth(),
        enabled = enabled,
        onClick = press,
        colors = if (primary) ChipDefaults.primaryChipColors() else ChipDefaults.secondaryChipColors(),
        label = { Text(label, maxLines = 2) },
        secondaryLabel = under
    )
}

/** The watch's own input: voice, keyboard or handwriting, as the person likes. */
@Composable
fun rememberSay(prompt: String, said: (String) -> Unit): () -> Unit {
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode != Activity.RESULT_OK) return@rememberLauncherForActivityResult
        val text = RemoteInput.getResultsFromIntent(result.data)?.getCharSequence("said")?.toString()?.trim()
        if (!text.isNullOrEmpty()) said(text)
    }
    return {
        val intent = RemoteInputIntentHelper.createActionRemoteInputIntent()
        RemoteInputIntentHelper.putRemoteInputsExtra(intent, listOf(RemoteInput.Builder("said").setLabel(prompt).build()))
        launcher.launch(intent)
    }
}

/** Runs a call off the main thread and brings the answer back to it. */
fun <T> background(context: Context, work: () -> T, done: (Result<T>) -> Unit) {
    val main = context.mainExecutor
    Thread {
        val result = runCatching(work)
        main.execute { done(result) }
    }.start()
}

fun Throwable.sentence(context: Context): String =
    (this as? ApiError)?.let { it.said ?: context.getString(it.text) } ?: context.getString(R.string.error_failed)

@Composable
fun context(): Context = LocalContext.current
