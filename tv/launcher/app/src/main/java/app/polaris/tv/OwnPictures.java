package app.polaris.tv;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * The person's own pictures for Home and the screensaver. They live beside the theme's in a folder of their own, so
 * a new theme never takes them away, and are kept at screen size whatever was picked.
 */
final class OwnPictures {

    static final String FOLDER = "pictures";
    /** Longest side kept: a 4K screen's, past which WallpaperSize refuses a picture anyway. */
    private static final int LONGEST = 3840;

    private OwnPictures() {
    }

    static File folder(File configDir) {
        return configDir == null ? null : new File(configDir, FOLDER);
    }

    /** The theme's collection with the person's own after it: what a picture can be picked from. */
    static List<File> all(File configDir) {
        List<File> all = new ArrayList<>(WallpaperRotation.images(configDir == null ? null : new File(configDir, "wallpapers")));
        all.addAll(WallpaperRotation.images(folder(configDir)));
        return all;
    }

    /** What opens this TV's own file or photo app, or null when it has none: many ship an empty stand-in for it. */
    static Intent chooser(Context context) {
        Intent ask = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*");
        ComponentName opens = ask.resolveActivity(context.getPackageManager());
        return opens == null || opens.getPackageName().contains("frameworkpackagestubs") ? null : ask;
    }

    /** A picture's file name as words: "winter-lake_02.jpg" is "Winter lake 02". */
    static String label(String fileName) {
        int dot = fileName.lastIndexOf('.');
        String words = (dot > 0 ? fileName.substring(0, dot) : fileName).replaceAll("[-_ ]+", " ").trim();
        return words.isEmpty() ? fileName : words.substring(0, 1).toUpperCase(Locale.ROOT) + words.substring(1);
    }

    /** Copies the picked picture in, scaled down to a screen's size. Blocks; returns the new file. */
    static File add(Context context, File configDir, Uri picked) throws IOException {
        File folder = folder(configDir);
        if (folder == null || !folder.isDirectory() && !folder.mkdirs()) throw new IOException("no folder");
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        try (InputStream in = context.getContentResolver().openInputStream(picked)) {
            BitmapFactory.decodeStream(in, null, options);
        } catch (SecurityException refused) {
            throw new IOException(refused);
        }
        int longest = Math.max(options.outWidth, options.outHeight);
        if (options.outWidth <= 0 || options.outHeight <= 0) throw new IOException("not a picture");
        options.inJustDecodeBounds = false;
        options.inSampleSize = 1;
        while (longest / options.inSampleSize > LONGEST) options.inSampleSize *= 2;
        Bitmap bitmap;
        try (InputStream in = context.getContentResolver().openInputStream(picked)) {
            bitmap = BitmapFactory.decodeStream(in, null, options);
        } catch (OutOfMemoryError tooBig) {
            throw new IOException(tooBig);
        }
        if (bitmap == null) throw new IOException("not a picture");
        File target = free(folder, name(context, picked));
        File partial = new File(folder, target.getName() + ".part");
        try (FileOutputStream out = new FileOutputStream(partial)) {
            if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 90, out)) throw new IOException("not written");
        } finally {
            bitmap.recycle();
        }
        if (!partial.renameTo(target)) {
            partial.delete();
            throw new IOException("not written");
        }
        return target;
    }

    private static String name(Context context, Uri picked) {
        String shown = null;
        try (Cursor row = context.getContentResolver().query(picked, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (row != null && row.moveToFirst()) shown = row.getString(0);
        } catch (RuntimeException unnamed) {
            // Some providers answer nothing here; the picture gets a plain name.
        }
        return safeName(shown);
    }

    /** The name without its extension, kept to letters, digits and dashes so it can be a file here. */
    static String safeName(String shown) {
        String base = shown == null ? "" : shown.substring(shown.lastIndexOf('/') + 1);
        int dot = base.lastIndexOf('.');
        if (dot > 0) base = base.substring(0, dot);
        base = base.replaceAll("[^\\p{L}\\p{N}]+", "-").replaceAll("^-+|-+$", "");
        if (base.length() > 40) base = base.substring(0, 40);
        return base.isEmpty() ? "picture" : base;
    }

    private static File free(File folder, String base) {
        File file = new File(folder, base + ".jpg");
        for (int i = 2; file.exists(); i++) file = new File(folder, base + "-" + i + ".jpg");
        return file;
    }

    /** The picture small enough for a list or the preview, or null when it cannot be read. */
    static Bitmap small(File file, int widthPx) {
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(file.getPath(), options);
        if (options.outWidth <= 0) return null;
        options.inJustDecodeBounds = false;
        options.inSampleSize = Math.max(1, options.outWidth / Math.max(1, widthPx));
        try {
            return BitmapFactory.decodeFile(file.getPath(), options);
        } catch (OutOfMemoryError tooBig) {
            return null;
        }
    }
}
