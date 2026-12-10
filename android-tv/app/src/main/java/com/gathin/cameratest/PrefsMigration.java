package com.gathin.cameratest;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.*;

/** One-time rename of build-version preference keys to plain names (same mapping as the desktop app). */
final class PrefsMigration {
    static final String[][] ALERT_KEYS={
        {"localDetectionEnabled51","localDetectionEnabled"},{"localQuietStart51","localQuietStart"},{"localQuietEnd51","localQuietEnd"},
        {"localQuiet51","localQuietEnabled"},{"detectionEngine54","detectionEngine"},{"localPreview51","localPreview"},
        {"localDetectionMode50","localDetectionMode"},{"aiQuality52","aiQuality"},{"aiNight53","aiNight"},{"aiZone52","aiZone"},
        {"aiConfirmMode53","aiConfirmMode"},{"aiFraming53","aiFraming"}
    };
    static final String[][] SECURITY_KEYS={{"dvrRetention44","dvrRetentionMinutes"}};
    static final String[][] ACTIVITY_PREFIXES={{"singleHD43:","singleHD:"}};
    private static boolean done;
    private PrefsMigration(){}
    /** Old key to new key moves for the keys currently stored. */
    static Map<String,String> plan(Set<String> existing,String[][] renamed,String[][] prefixes){
        Map<String,String> moves=new LinkedHashMap<>();
        for(String[] r:renamed)if(existing.contains(r[0]))moves.put(r[0],r[1]);
        for(String key:existing)for(String[] p:prefixes)if(key.startsWith(p[0]))moves.put(key,p[1]+key.substring(p[0].length()));
        return moves;
    }
    private static void migrate(SharedPreferences prefs,String[][] renamed,String[][] prefixes){
        Map<String,?> all=prefs.getAll();
        Map<String,String> moves=plan(all.keySet(),renamed,prefixes);
        if(moves.isEmpty())return;
        SharedPreferences.Editor e=prefs.edit();
        for(Map.Entry<String,String> m:moves.entrySet()){
            Object v=all.get(m.getKey());
            if(!all.containsKey(m.getValue())){
                if(v instanceof Boolean)e.putBoolean(m.getValue(),(Boolean)v);
                else if(v instanceof String)e.putString(m.getValue(),(String)v);
                else if(v instanceof Integer)e.putInt(m.getValue(),(Integer)v);
                else if(v instanceof Long)e.putLong(m.getValue(),(Long)v);
                else if(v instanceof Float)e.putFloat(m.getValue(),(Float)v);
            }
            e.remove(m.getKey());
        }
        e.commit();
    }
    static synchronized void run(Context context){
        if(done)return;
        Context c=context.getApplicationContext();
        migrate(c.getSharedPreferences("security_alert_options",Context.MODE_PRIVATE),ALERT_KEYS,new String[0][]);
        migrate(c.getSharedPreferences("view_security",Context.MODE_PRIVATE),SECURITY_KEYS,new String[0][]);
        // Activity.getPreferences(MODE_PRIVATE) stores under the activity's class name.
        migrate(c.getSharedPreferences("MainActivity",Context.MODE_PRIVATE),new String[0][],ACTIVITY_PREFIXES);
        done=true;
    }
}
