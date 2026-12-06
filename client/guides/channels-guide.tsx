import { useTranslation } from 'react-i18next'
import { getServerOrigin } from '../network/server-url'
import { RULES_PATH } from '../rules/rules-urls'
import { GuidePage } from './guide-page'
import { CHANNELS_GUIDE_PATH } from './guide-urls'

export function ChannelsGuidePage() {
  const { t } = useTranslation()

  const markdown = [
    t(
      'chat.explainer.intro',
      'Channels are spaces to meet other players, find practice partners, and keep your ' +
        'community together. Most channels are run by their members, with an owner and ' +
        'moderators who look after the conversation. Here’s how to join in, run your own ' +
        'channel, and understand who can moderate what.',
    ),
    t('chat.explainer.joining', {
      defaultValue:
        '## Finding and creating channels\n\nBrowse or search [Chat channels]({{channelsUrl}}) ' +
        'and choose **Join** to become a member of a public channel. Your joined channels ' +
        'stay in your channel list when you close the app or go offline.\n\nChoose ' +
        '**Create channel** to start a community of your own. You become its owner and can ' +
        'set its description, topic, banner, badge, and privacy. A channel’s description ' +
        'is a good place to explain what it’s for and any community expectations.',
      channelsUrl: getServerOrigin() + '/chat/list',
    }),
    t(
      'chat.explainer.privacy',
      '## Public and private channels\n\n**Public channels** appear in the channel browser ' +
        'and can be joined by anyone who isn’t banned from them. Share a channel link to ' +
        'help people find one.\n\n**Private channels** are hidden from the public browser. ' +
        'New members need an invite link to join; an ordinary channel link doesn’t grant ' +
        'access. The owner decides whether other members can create invites. Invite links ' +
        'can have an expiration and a limit on how many people can use them, and the owner ' +
        'can revoke them in **Channel settings → Users → Invite links**. A valid invite ' +
        'doesn’t bypass a channel ban.\n\nPrivate means access is limited, but it doesn’t ' +
        'exempt a channel from platform rules. ShieldBattery staff with channel moderation ' +
        'authority can access and moderate private channels too.',
    ),
    t(
      'chat.explainer.roles',
      '## Owners, moderators, and members\n\n* **Members** can chat and delete their own ' +
        'text messages. Joining a channel doesn’t give you authority over other ' +
        'members.\n* **Channel moderators** are members who have been granted at least one ' +
        'moderation permission in that channel. Their badge identifies their role, but ' +
        'their exact tools depend on their permissions.\n* **The owner** controls the ' +
        'channel’s settings, assigns moderation permissions, and can moderate members and ' +
        'channel moderators.\n\nThese roles apply to that channel. Being a channel owner ' +
        'or moderator doesn’t make someone a ShieldBattery staff member. **Official ' +
        'channels** have no member owner and are managed by ShieldBattery staff.',
    ),
    t(
      'chat.explainer.permissions',
      '## Giving someone moderation permissions\n\nOpen the channel’s **More actions** ' +
        'menu, then **Channel settings → Users → Permissions**, and select a member. ' +
        'Owners can grant or remove these permissions:\n\n* **Kick:** remove a member ' +
        'from the channel.\n* **Ban:** ban members and manage channel bans.\n* **Edit ' +
        'permissions:** grant or remove moderation permissions for members. This also ' +
        'allows kicking, banning, and managing bans, so give it only to people you trust ' +
        'to appoint other moderators.\n\nAny of these permissions also lets a moderator ' +
        'delete ordinary members’ messages. Channel moderators can’t kick or ban the ' +
        'owner or other moderators, delete their messages, or change another moderator’s ' +
        'permissions. The owner can manage channel moderators; only ShieldBattery staff ' +
        'with channel moderation authority can moderate the owner. Moderation ' +
        'permissions don’t grant access to the channel’s general settings.',
    ),
    t(
      'chat.explainer.actions',
      '## Kicks, bans, and deleted messages\n\nUse a member’s context menu for **Kick** ' +
        'or **Ban**, or type `/kick <user> [reason]` or `/ban <user> [reason]` in the ' +
        'channel. The same permissions apply to menus and commands.\n\n* A **kick** ' +
        'removes someone from the channel but doesn’t prevent them from joining again. ' +
        'A private channel still requires an invite to rejoin.\n* A **ban** removes ' +
        'someone and prevents them from rejoining until they’re unbanned. People with ' +
        'ban-management authority can review and remove bans in **Channel settings → ' +
        'Users → Banned users**. Unbanning allows someone to join again; it doesn’t ' +
        'automatically add them back.\n* **Delete message** removes a message from the ' +
        'channel for everyone. Use the message’s menu to delete your own text messages ' +
        'or, if you have authority, moderate someone else’s.\n\nA channel kick or ban ' +
        'applies to that channel. It doesn’t by itself restrict someone from playing ' +
        'games or using other channels on ShieldBattery.',
    ),
    t(
      'chat.explainer.ownership',
      '## Leaving and transferring ownership\n\nLeaving a channel removes your ' +
        'moderation permissions. Rejoining won’t restore them.\n\nAn owner can hand ' +
        'ownership to another member using **Transfer ownership** in **Channel settings ' +
        '→ Users → Permissions**. If the owner leaves instead, ownership passes ' +
        'automatically to a remaining member, prioritizing moderation permissions and ' +
        'then how long they’ve been a member. Choose a successor before leaving if ' +
        'you want to decide who takes over.\n\nWhen the last member leaves a ' +
        'non-official channel, the channel and its message history are permanently ' +
        'deleted. Going offline or closing the app doesn’t count as leaving.',
    ),
    t('chat.explainer.platformRules', {
      defaultValue:
        '## Channel moderation and platform rules\n\nChannel owners and moderators ' +
        'look after their own communities. Follow the channel’s expectations as well as ' +
        'the [ShieldBattery platform rules]({{rulesUrl}}), which apply in every channel, ' +
        'including private ones.\n\nShieldBattery staff with channel moderation ' +
        'authority can intervene across channels, including moderating owners, renaming ' +
        'channels, and closing or deleting them. Platform enforcement can also include ' +
        'chat, matchmaking, or platform restrictions. A channel owner’s permission ' +
        'doesn’t override the platform rules.',
      rulesUrl: getServerOrigin() + RULES_PATH,
    }),
  ].join('\n\n')

  return (
    <GuidePage
      path={CHANNELS_GUIDE_PATH}
      title={t('chat.explainer.title', 'How channels and moderation work')}
      markdown={markdown}
    />
  )
}
