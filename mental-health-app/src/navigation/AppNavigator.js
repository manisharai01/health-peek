import React from 'react';
import { Text, View, StyleSheet, Platform, Image, useWindowDimensions } from 'react-native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import LinearGradient from 'react-native-linear-gradient';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { FONTS, SHADOWS } from '../theme';
import { useTheme } from '../context/ThemeContext';

function LogoTitle({ title }) {
  const { colors } = useTheme();
  return (
    <View style={styles.headerLogoRow}>
      <Image
        source={require('../assets/logo.png')}
        style={styles.headerLogoImg}
        resizeMode="contain"
      />
      <Text style={[styles.headerLogoText, { color: colors.text }]}>{title}</Text>
    </View>
  );
}

// Defined once at module level so React keeps the same component type between renders.
const analyzeTitle = () => <LogoTitle title="Analyze" />;
const dashboardTitle = () => <LogoTitle title="Dashboard" />;
const articlesTitle = () => <LogoTitle title="Articles" />;
const profileTitle = () => <LogoTitle title="Profile" />;
const companionTitle = () => <LogoTitle title="Companion" />;

// Screens
import AnalyzeScreen from '../screens/analysis/AnalyzeScreen';
import ChatImportScreen from '../screens/analysis/ChatImportScreen';
import AnalysisHistoryScreen from '../screens/analysis/AnalysisHistoryScreen';
import ChatHistoryScreen from '../screens/analysis/ChatHistoryScreen';
import ChatDetailScreen from '../screens/analysis/ChatDetailScreen';
import DashboardScreen from '../screens/dashboard/DashboardScreen';
import SuggestionsScreen from '../screens/dashboard/SuggestionsScreen';
import BlogListScreen from '../screens/blogs/BlogListScreen';
import BlogDetailScreen from '../screens/blogs/BlogDetailScreen';
import AdminBlogScreen from '../screens/blogs/AdminBlogScreen';
import ExportScreen from '../screens/export/ExportScreen';
import ProfileScreen from '../screens/profile/ProfileScreen';
import CompanionScreen from '../screens/companion/CompanionScreen';

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

function useScreenOptions() {
  const { colors } = useTheme();
  return {
    headerStyle: {
      backgroundColor: colors.surface,
      elevation: 0,
      shadowOpacity: 0,
      borderBottomWidth: 0,
    },
    headerTintColor: colors.primary,
    headerTitleStyle: { ...FONTS.bold, fontSize: 18, color: colors.text },
    headerShadowVisible: false,
    headerBackTitleVisible: false,
    contentStyle: { backgroundColor: colors.background },
    animation: 'slide_from_right',
  };
}

// -- Analyze Stack --
function AnalyzeStack() {
  const screenOptions = useScreenOptions();
  return (
    <Stack.Navigator screenOptions={screenOptions}>
      <Stack.Screen name="AnalyzeMain" component={AnalyzeScreen} options={{ headerTitle: analyzeTitle }} />
      <Stack.Screen name="ChatImport" component={ChatImportScreen} options={{ title: 'Import Chat' }} />
      <Stack.Screen name="AnalysisHistory" component={AnalysisHistoryScreen} options={{ title: 'Analysis History' }} />
      <Stack.Screen name="ChatHistory" component={ChatHistoryScreen} options={{ title: 'Chat Imports' }} />
      <Stack.Screen name="ChatDetail" component={ChatDetailScreen} options={{ title: 'Chat Details' }} />
    </Stack.Navigator>
  );
}

// -- Dashboard Stack --
function DashboardStack() {
  const screenOptions = useScreenOptions();
  return (
    <Stack.Navigator screenOptions={screenOptions}>
      <Stack.Screen name="DashboardMain" component={DashboardScreen} options={{ headerTitle: dashboardTitle }} />
      <Stack.Screen name="Suggestions" component={SuggestionsScreen} options={{ title: 'Suggestions' }} />
    </Stack.Navigator>
  );
}

// -- Blog Stack --
function BlogStack() {
  const screenOptions = useScreenOptions();
  return (
    <Stack.Navigator screenOptions={screenOptions}>
      <Stack.Screen name="BlogList" component={BlogListScreen} options={{ headerTitle: articlesTitle }} />
      <Stack.Screen name="BlogDetail" component={BlogDetailScreen} options={{ title: 'Article' }} />
      <Stack.Screen name="AdminBlog" component={AdminBlogScreen} options={{ title: 'Write Article' }} />
    </Stack.Navigator>
  );
}

// -- More Stack (Profile, Export) --
function MoreStack() {
  const screenOptions = useScreenOptions();
  return (
    <Stack.Navigator screenOptions={screenOptions}>
      <Stack.Screen name="Profile" component={ProfileScreen} options={{ headerTitle: profileTitle }} />
      <Stack.Screen name="Export" component={ExportScreen} options={{ title: 'Export & Reports' }} />
      <Stack.Screen name="AnalysisHistory" component={AnalysisHistoryScreen} options={{ title: 'Analysis History' }} />
      <Stack.Screen name="ChatHistory" component={ChatHistoryScreen} options={{ title: 'Chat Imports' }} />
      <Stack.Screen name="ChatDetail" component={ChatDetailScreen} options={{ title: 'Chat Details' }} />
    </Stack.Navigator>
  );
}

// -- Companion Stack --
function CompanionStack() {
  const screenOptions = useScreenOptions();
  return (
    <Stack.Navigator screenOptions={screenOptions}>
      <Stack.Screen
        name="CompanionMain"
        component={CompanionScreen}
        options={{ headerTitle: companionTitle }}
      />
    </Stack.Navigator>
  );
}

const TAB_ICONS = {
  Analyze: 'manage-search',
  Dashboard: 'insert-chart-outlined',
  Companion: 'chat',
  Blogs: 'article',
  More: 'person-outline',
};

function TabIcon({ routeName, focused }) {
  const { colors, gradients } = useTheme();
  const iconName = TAB_ICONS[routeName] || 'circle';
  const color = focused ? colors.primary : colors.textLight;
  return (
    <View style={styles.tabIconContainer}>
      {focused && (
        <LinearGradient
          colors={gradients.primary}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={styles.activeIndicator}
        />
      )}
      <View style={focused ? styles.tabIconBgActive : styles.tabIconBg}>
        <MaterialIcons name={iconName} size={22} color={color} />
      </View>
    </View>
  );
}

const tabIconFor = (routeName) => function TabBarIcon({ focused }) {
  return <TabIcon routeName={routeName} focused={focused} />;
};

// -- Main Tab Navigator --
export default function AppNavigator() {
  const { colors } = useTheme();
  // Five tabs on a 320 dp phone leave 64 dp each: "Companion" only fits at 10 sp
  const { width } = useWindowDimensions();
  const labelSize = width < 360 ? 10 : 11;
  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarHideOnKeyboard: true,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textLight,
        tabBarStyle: {
          backgroundColor: colors.surface,
          borderTopWidth: 0,
          borderTopColor: colors.border,
          height: Platform.OS === 'ios' ? 88 : 72,
          paddingBottom: Platform.OS === 'ios' ? 28 : 12,
          paddingTop: 8,
          ...SHADOWS.medium,
        },
        tabBarLabelStyle: {
          ...FONTS.semiBold,
          fontSize: labelSize,
          marginTop: 2,
        },
        tabBarIcon: tabIconFor(route.name),
      })}
    >
      <Tab.Screen name="Analyze" component={AnalyzeStack} />
      <Tab.Screen name="Dashboard" component={DashboardStack} />
      <Tab.Screen name="Companion" component={CompanionStack} options={{ tabBarLabel: 'Companion' }} />
      <Tab.Screen name="Blogs" component={BlogStack} options={{ tabBarLabel: 'Articles' }} />
      <Tab.Screen name="More" component={MoreStack} />
    </Tab.Navigator>
  );
}

const styles = StyleSheet.create({
  headerLogoRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  headerLogoImg: {
    width: 28,
    height: 28,
    marginRight: 8,
    borderRadius: 14,
  },
  headerLogoText: {
    ...FONTS.bold,
    fontSize: 18,
  },
  tabIconContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 52,
    height: 34,
  },
  activeIndicator: {
    position: 'absolute',
    top: -8,
    width: 28,
    height: 3,
    borderRadius: 2,
  },
  tabIconBg: {
    width: 36,
    height: 28,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  tabIconBgActive: {
    width: 36,
    height: 28,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(139, 92, 246, 0.12)',
  },
});
