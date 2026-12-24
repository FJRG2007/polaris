package app.polaris.tv;

import android.app.Dialog;
import android.content.Context;
import android.content.DialogInterface;
import android.graphics.drawable.ColorDrawable;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/**
 * The sheet Launcher settings opens at the side of the screen for a choice or a question: a title, a text, a list
 * or a field, and the answers under it, every one a row the remote reaches. It takes AlertDialog.Builder's calls,
 * so a screen moves to it by changing one name.
 */
final class Panel {

    private static final int[] ANSWER_ORDER = {DialogInterface.BUTTON_POSITIVE, DialogInterface.BUTTON_NEUTRAL,
            DialogInterface.BUTTON_NEGATIVE};

    /** Reads the small pictures one at a time, so a long list never decodes a hundred at once. */
    private static final java.util.concurrent.ExecutorService READER = java.util.concurrent.Executors.newSingleThreadExecutor();

    private final Context context;
    private final float density;
    private final Dialog dialog;
    private final TextView title;
    private final TextView message;
    private final LinearLayout list;
    private final LinearLayout answers;
    private final SettingRow[] buttons = new SettingRow[3];
    /** What has the focus when the panel opens: the choice in force, or else the first row. */
    private View first;

    Panel(Context context) {
        this.context = context;
        density = context.getResources().getDisplayMetrics().density;
        dialog = new Dialog(context, R.style.Theme_PolarisTv_Panel);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        ScrollView scroll = new ScrollView(context);
        scroll.setBackgroundResource(R.drawable.panel_bg);
        scroll.setFillViewport(true);
        scroll.setVerticalScrollBarEnabled(false);
        LinearLayout body = column();
        body.setPadding(dp(28), dp(36), dp(28), dp(28));
        scroll.addView(body);
        title = text(24, 0xFFFFFFFF);
        message = text(15, 0xB3FFFFFF);
        message.setLineSpacing(dp(3), 1f);
        list = column();
        answers = column();
        body.addView(title, spaced(0));
        body.addView(message, spaced(12));
        body.addView(list, spaced(18));
        body.addView(answers, spaced(10));
        title.setVisibility(View.GONE);
        message.setVisibility(View.GONE);
        if (context.getResources().getBoolean(R.bool.rtl_menu_bar)) scroll.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        dialog.setContentView(scroll);
    }

    Panel setTitle(CharSequence words) {
        title.setText(words);
        title.setVisibility(TextUtils.isEmpty(words) ? View.GONE : View.VISIBLE);
        return this;
    }

    Panel setTitle(int words) {
        return setTitle(context.getString(words));
    }

    Panel setMessage(CharSequence words) {
        message.setText(words);
        message.setVisibility(TextUtils.isEmpty(words) ? View.GONE : View.VISIBLE);
        return this;
    }

    Panel setMessage(int words) {
        return setMessage(context.getString(words));
    }

    /** Rows that each do one thing and close the panel. */
    Panel setItems(String[] names, DialogInterface.OnClickListener picked) {
        for (int i = 0; i < names.length; i++) {
            int which = i;
            SettingRow row = row(names[i]);
            row.setOnClickListener(v -> {
                dialog.dismiss();
                picked.onClick(dialog, which);
            });
            add(row, i == 0);
        }
        return this;
    }

    /** One of several, the one in force marked. The listener closes the panel. */
    Panel setSingleChoiceItems(String[] names, int checked, DialogInterface.OnClickListener picked) {
        for (int i = 0; i < names.length; i++) {
            int which = i;
            SettingRow row = row(names[i]);
            row.setSelected(i == checked);
            row.setOnClickListener(v -> picked.onClick(dialog, which));
            add(row, i == checked);
        }
        return this;
    }

    /** Puts a small copy of {@code file} at the start of row {@code at}; its room is kept while it is read. */
    Panel picture(int at, java.io.File file) {
        SettingRow row = (SettingRow) list.getChildAt(at);
        row.setCompoundDrawablePadding(dp(14));
        row.setCompoundDrawables(sized(new ColorDrawable(0x1FFFFFFF)), null, null, null);
        READER.execute(() -> {
            android.graphics.Bitmap small = OwnPictures.small(file, dp(80));
            if (small != null) row.post(() -> row.setCompoundDrawables(sized(
                    new android.graphics.drawable.BitmapDrawable(context.getResources(), small)), null, null, null));
        });
        return this;
    }

    private android.graphics.drawable.Drawable sized(android.graphics.drawable.Drawable drawable) {
        drawable.setBounds(0, 0, dp(80), dp(45));
        return drawable;
    }

    Panel setMultiChoiceItems(String[] names, boolean[] checked, DialogInterface.OnMultiChoiceClickListener picked) {
        boolean[] state = checked.clone();
        for (int i = 0; i < names.length; i++) {
            int which = i;
            SettingRow row = row(names[i]);
            row.on(state[i]);
            row.setOnClickListener(v -> {
                state[which] = !state[which];
                row.on(state[which]);
                picked.onClick(dialog, which, state[which]);
            });
            add(row, i == 0);
        }
        return this;
    }

    Panel setView(View view) {
        if (view instanceof EditText) {
            EditText field = (EditText) view;
            field.setBackgroundResource(R.drawable.settings_field_bg);
            field.setTextColor(0xFFFFFFFF);
            field.setHintTextColor(0x80FFFFFF);
            field.setTypeface(UiFont.get(context, R.string.font_regular));
            field.setTextSize(18);
            field.setPadding(dp(16), dp(12), dp(16), dp(12));
        }
        list.addView(view, spaced(0));
        first = view;
        return this;
    }

    Panel setPositiveButton(int words, DialogInterface.OnClickListener answer) {
        return answer(DialogInterface.BUTTON_POSITIVE, words, answer);
    }

    Panel setNeutralButton(int words, DialogInterface.OnClickListener answer) {
        return answer(DialogInterface.BUTTON_NEUTRAL, words, answer);
    }

    Panel setNegativeButton(int words, DialogInterface.OnClickListener answer) {
        return answer(DialogInterface.BUTTON_NEGATIVE, words, answer);
    }

    Panel setCancelable(boolean cancelable) {
        dialog.setCancelable(cancelable);
        return this;
    }

    Panel setOnCancelListener(DialogInterface.OnCancelListener listener) {
        dialog.setOnCancelListener(listener);
        return this;
    }

    /** An answer's row, once it has been set. */
    TextView getButton(int which) {
        return buttons[-which - 1];
    }

    boolean isShowing() {
        return dialog.isShowing();
    }

    void dismiss() {
        dialog.dismiss();
    }

    Panel show() {
        Window window = dialog.getWindow();
        window.setBackgroundDrawable(new ColorDrawable(0));
        window.setLayout(dp(400), ViewGroup.LayoutParams.MATCH_PARENT);
        window.setGravity(Gravity.END | Gravity.FILL_VERTICAL);
        window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
        window.setDimAmount(0.45f);
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        dialog.show();
        View focus = first != null ? first : answers.getChildAt(0);
        if (focus != null) focus.requestFocus();
        return this;
    }

    private Panel answer(int which, int words, DialogInterface.OnClickListener answer) {
        SettingRow row = row(context.getString(words));
        row.setOnClickListener(v -> {
            dialog.dismiss();
            if (answer != null) answer.onClick(dialog, which);
        });
        buttons[-which - 1] = row;
        // Read as yes, the other way, no - whatever order they were set in.
        answers.removeAllViews();
        for (int at : ANSWER_ORDER) {
            if (buttons[-at - 1] != null) answers.addView(buttons[-at - 1], spaced(8));
        }
        return this;
    }

    private void add(View row, boolean focus) {
        list.addView(row, spaced(list.getChildCount() == 0 ? 0 : 6));
        if (focus || first == null) first = row;
    }

    private SettingRow row(String words) {
        SettingRow row = new SettingRow(context);
        row.setBackgroundResource(R.drawable.settings_choice_bg);
        row.setTextColor(context.getColorStateList(R.color.settings_row_text));
        row.setTypeface(UiFont.get(context, R.string.font_regular));
        row.setTextSize(17);
        row.setMinHeight(dp(48));
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPaddingRelative(dp(18), dp(8), dp(18), dp(8));
        row.setFocusable(true);
        row.setClickable(true);
        row.name(words, null);
        return row;
    }

    private LinearLayout column() {
        LinearLayout column = new LinearLayout(context);
        column.setOrientation(LinearLayout.VERTICAL);
        return column;
    }

    private TextView text(int sp, int color) {
        TextView view = new TextView(context);
        view.setTextSize(sp);
        view.setTextColor(color);
        view.setTypeface(UiFont.get(context, R.string.font_regular));
        return view;
    }

    private LinearLayout.LayoutParams spaced(int top) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(top);
        return params;
    }

    private int dp(int value) {
        return Math.round(value * density);
    }
}
