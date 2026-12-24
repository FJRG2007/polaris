package app.polaris.tv;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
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
    /** Starts every name kept here. A theme's file name cannot hold "~" (ThemeFiles), so the two never collide. */
    static final String PREFIX = "own~";

    private OwnPictures() {
    }

    static File folder(File configDir) {
        return configDir == null ? null : new File(configDir, FOLDER);
    }

    /** The theme's collection with the person's own after it: what a picture can be picked from. */
    static List<File> all(File configDir) {
        List<File> all = new ArrayList<>(WallpaperRotation.images(configDir == null ? null : new File(configDir, "wallpapers")));
        all.addAll(own(configDir));
        return all;
    }

    /** The person's own pictures alone: what can be removed. */
    static List<File> own(File configDir) {
        return WallpaperRotation.images(folder(configDir));
    }

    /** True when the folder holds as many pictures as the pickers list, so one more would never be offered. */
    static boolean full(File configDir) {
        return own(configDir).size() >= WallpaperRotation.MOST;
    }

    /** What opens this TV's own file or photo app, or null when it has none: many ship an empty stand-in for it. */
    static Intent chooser(Context context) {
        Intent ask = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*");
        ComponentName opens = ask.resolveActivity(context.getPackageManager());
        return opens == null || opens.getPackageName().contains("frameworkpackagestubs") ? null : ask;
    }

    /** A picture's file name as words: "winter-lake_02.jpg" is "Winter lake 02". */
    static String label(String fileName) {
        String name = fileName.startsWith(PREFIX) ? fileName.substring(PREFIX.length()) : fileName;
        int dot = name.lastIndexOf('.');
        String words = (dot > 0 ? name.substring(0, dot) : name).replaceAll("[-_ ]+", " ").trim();
        return words.isEmpty() ? name : words.substring(0, 1).toUpperCase(Locale.ROOT) + words.substring(1);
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
        if (options.outWidth <= 0 || options.outHeight <= 0) throw new IOException("not a picture");
        options.inJustDecodeBounds = false;
        options.inSampleSize = sample(options.outWidth, options.outHeight);
        int orientation = orientation(context, picked);
        Bitmap bitmap;
        try (InputStream in = context.getContentResolver().openInputStream(picked)) {
            bitmap = upright(BitmapFactory.decodeStream(in, null, options), orientation);
        } catch (OutOfMemoryError tooBig) {
            throw new IOException(tooBig);
        }
        if (bitmap == null) throw new IOException("not a picture");
        File target = free(folder, name(context, picked));
        File partial = new File(folder, target.getName() + ".part");
        try (FileOutputStream out = new FileOutputStream(partial)) {
            if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 90, out)) throw new IOException("not written");
        } catch (IOException unwritten) {
            partial.delete();
            throw unwritten;
        } finally {
            bitmap.recycle();
        }
        if (!partial.renameTo(target)) {
            partial.delete();
            throw new IOException("not written");
        }
        return target;
    }

    /** How much smaller a picture is read: until it fits a 4K screen and WallpaperSize accepts what is left. */
    static int sample(int width, int height) {
        int sample = 1;
        while (Math.max(width, height) / sample > LONGEST
                || !WallpaperSize.accepted((width + sample - 1) / sample, (height + sample - 1) / sample)) sample *= 2;
        return sample;
    }

    private static int orientation(Context context, Uri picked) {
        try (InputStream in = context.getContentResolver().openInputStream(picked)) {
            return new ExifInterface(in).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
        } catch (IOException | RuntimeException untagged) {
            return ExifInterface.ORIENTATION_NORMAL;
        }
    }

    /** The picture turned the way its camera says it was held: a JPEG written from a bitmap no longer says it. */
    static Bitmap upright(Bitmap bitmap, int orientation) {
        if (bitmap == null) return null;
        Matrix turn = new Matrix();
        switch (orientation) {
            case ExifInterface.ORIENTATION_FLIP_HORIZONTAL: turn.setScale(-1, 1); break;
            case ExifInterface.ORIENTATION_ROTATE_180: turn.setRotate(180); break;
            case ExifInterface.ORIENTATION_FLIP_VERTICAL: turn.setScale(1, -1); break;
            case ExifInterface.ORIENTATION_TRANSPOSE: turn.setRotate(90); turn.postScale(-1, 1); break;
            case ExifInterface.ORIENTATION_ROTATE_90: turn.setRotate(90); break;
            case ExifInterface.ORIENTATION_TRANSVERSE: turn.setRotate(-90); turn.postScale(-1, 1); break;
            case ExifInterface.ORIENTATION_ROTATE_270: turn.setRotate(-90); break;
            default: return bitmap;
        }
        Bitmap turned = Bitmap.createBitmap(bitmap, 0, 0, bitmap.getWidth(), bitmap.getHeight(), turn, true);
        if (turned != bitmap) bitmap.recycle();
        return turned;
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

    static File free(File folder, String base) {
        File file = new File(folder, PREFIX + base + ".jpg");
        for (int i = 2; file.exists(); i++) file = new File(folder, PREFIX + base + "-" + i + ".jpg");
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
